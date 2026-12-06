import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Film, RefreshCw, Search, X } from "lucide-react";
import {
  ApiError,
  buildLibraryAudit,
  cancelScan,
  CurrentScanResponse,
  getLibraryArtwork,
  getLibraryCatalog,
  getLibraryLocalArtwork,
  getCurrentScanFiles,
  getScanJob,
  getWebSettings,
  libraryArtworkUrl,
  LibraryAuditResponse,
  LibraryAuditRow,
  LibraryCatalogItem,
  MediaFileRow,
  setFileSelection,
  startScan,
  WebSettings
} from "../api";
import { SectionHeader } from "../components/SectionHeader";
import { useMediaLibraryActions } from "../state/MediaLibraryContext";

type LibraryFilter = "all" | "matching" | "mismatch" | "undetermined";

// Only the audit is kept: the file rows come back from the backend on a handoff.
type LibraryViewSnapshot = {
  auditResult: LibraryAuditResponse;
  statusText: string;
  artworkGeneration: number;
};

type PersistedLibraryViewSnapshot = {
  signature: string;
  snapshot: LibraryViewSnapshot;
};

type PendingTitleRebuild = {
  jobId: string;
  sourceId: string;
  title: LibraryTitle;
};

// Library audits can contain hundreds of detailed file rows. Keep the hot copy
// in memory and mirror completed snapshots to IndexedDB, which avoids the small
// synchronous Web Storage quota while surviving navigation and browser reloads.
const libraryViewCache = new Map<string, LibraryViewSnapshot>();
// The ignore rules the cached views were built with.
let libraryViewCacheRules = "";
const scanResultsLost = "The scan results are no longer held. Scan the library again.";

export function resetLibraryViewCacheForTests() {
  libraryViewCache.clear();
  libraryViewCacheRules = "";
}

export function LibraryPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { setWorkingView } = useMediaLibraryActions();
  const webSettings = useQuery({ queryKey: ["web-settings"], queryFn: getWebSettings });
  const [auditResult, setAuditResult] = useState<LibraryAuditResponse | null>(null);
  const [selectedTitleId, setSelectedTitleId] = useState("");
  const [checkedTitleIds, setCheckedTitleIds] = useState<ReadonlySet<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [selectedSource, setSelectedSource] = useState("");
  const [scanJobId, setScanJobId] = useState<string | null>(null);
  const [pendingOverviewScanId, setPendingOverviewScanId] = useState<string | null>(null);
  const [isAuditingLibraries, setIsAuditingLibraries] = useState(false);
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [searchText, setSearchText] = useState("");
  const [statusText, setStatusText] = useState("Choose a library and build its overview.");
  const [artworkGeneration, setArtworkGeneration] = useState(0);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; titleId: string } | null>(null);
  const [pendingTitleRebuild, setPendingTitleRebuild] = useState<PendingTitleRebuild | null>(null);
  const [rejectedPosterServers, setRejectedPosterServers] = useState<Record<string, string>>({});
  const probedPosterServers = useRef(new Set<string>());
  const [handoff, setHandoff] = useState({ sending: false, message: "" });
  const handoffRunning = useRef(false);
  const selectedSourceRef = useRef(selectedSource);
  const buildSourcesRef = useRef<LibrarySourceOption[]>([]);
  const automaticBuildKey = useRef("");
  const mounted = useRef(true);
  selectedSourceRef.current = selectedSource;

  useEffect(() => () => {
    mounted.current = false;
  }, []);

  const sourceOptions = useMemo(
    () => librarySourceOptions(webSettings.data).filter((root) => root.paths.length > 0),
    [webSettings.data]
  );

  useEffect(() => {
    if (sourceOptions.length === 0) {
      setSelectedSource("");
      return;
    }
    if (!sourceOptions.some((source) => source.id === selectedSource)) {
      activateSource(sourceOptions[0].id);
    }
  }, [selectedSource, sourceOptions]);

  const selectedSourceOption = sourceOptions.find((source) => source.id === selectedSource);
  const catalog = useQuery({
    queryKey: ["library-catalog", selectedSourceOption?.serverId, selectedSourceOption?.libraryName],
    queryFn: () => getLibraryCatalog({
      serverId: selectedSourceOption!.serverId!,
      libraryName: selectedSourceOption!.libraryName!
    }),
    enabled: Boolean(selectedSourceOption?.serverId && selectedSourceOption.libraryName),
    staleTime: 5 * 60 * 1000,
    gcTime: Number.POSITIVE_INFINITY
  });

  const scanStart = useMutation({
    mutationFn: (request: { sources: string[]; ignoredFolderNames: string[]; forceRefresh: boolean }) => startScan({ ...request, keepWorkingSet: true }),
    onSuccess: (job) => {
      setScanJobId(job.id);
      setPendingOverviewScanId(job.id);
      setStatusText("Loading all configured libraries...");
    },
    onError: (error) => {
      setPendingOverviewScanId(null);
      setStatusText(error instanceof Error ? error.message : "Library scan failed to start.");
    }
  });
  const titleScanStart = useMutation({
    mutationFn: ({ title: _title, sourceId: _sourceId, ...request }: { title: LibraryTitle; sourceId: string; sources: string[]; ignoredFolderNames: string[]; forceRefresh: boolean }) => startScan({ ...request, keepWorkingSet: true }),
    onSuccess: (job, variables) => {
      setScanJobId(job.id);
      setPendingTitleRebuild({ jobId: job.id, sourceId: variables.sourceId, title: variables.title });
      setStatusText(`Rebuilding ${variables.title.title}...`);
    },
    onError: (error) => {
      setPendingTitleRebuild(null);
      setStatusText(error instanceof Error ? error.message : "Title rebuild failed to start.");
    }
  });
  const scanCancel = useMutation({
    mutationFn: cancelScan,
    onSuccess: () => setStatusText("Cancel requested for the library scan."),
    onError: (error) => setStatusText(error instanceof Error ? error.message : "Cancel failed.")
  });
  const scanJob = useQuery({
    queryKey: ["library-cache-job", scanJobId],
    queryFn: () => getScanJob(scanJobId!),
    enabled: scanJobId !== null,
    gcTime: 0,
    refetchInterval: (query) => {
      const job = query.state.data;
      return job && ["Completed", "Failed", "Skipped", "Canceled"].includes(job.status) ? false : 1000;
    }
  });

  const currentScanJob = scanJob.data;
  const isBusy = scanStart.isPending
    || titleScanStart.isPending
    || isAuditingLibraries
    || currentScanJob?.status === "Queued"
    || currentScanJob?.status === "WaitingForResources"
    || currentScanJob?.status === "Running"
    || currentScanJob?.status === "Canceling";
  const progressText = currentScanJob?.total ? `${currentScanJob.completed}/${currentScanJob.total} files` : "preparing";

  useEffect(() => {
    if (!currentScanJob) return;
    if (["Queued", "WaitingForResources", "Running", "Canceling"].includes(currentScanJob.status)) {
      setStatusText(pendingTitleRebuild?.jobId === currentScanJob.id
        ? `Rebuilding ${pendingTitleRebuild.title.title}: ${progressText}`
        : `Scanning library: ${progressText}`);
      return;
    }
    // The server holds a Library scan's files only for a while; counts without them are not an empty library.
    const filesLost = currentScanJob.status === "Completed" && currentScanJob.files.length === 0 && currentScanJob.summary.total > 0;
    if (filesLost && currentScanJob.id === pendingTitleRebuild?.jobId) {
      setPendingTitleRebuild(null);
      setStatusText(scanResultsLost);
    } else if (filesLost && currentScanJob.id === pendingOverviewScanId) {
      setPendingOverviewScanId(null);
      setStatusText(scanResultsLost);
    } else if (currentScanJob.status === "Completed" && currentScanJob.id === pendingTitleRebuild?.jobId) {
      const pending = pendingTitleRebuild;
      setPendingTitleRebuild(null);
      setIsAuditingLibraries(true);
      // The audit needs only the paths; dropping the job lets its rows go.
      setScanJobId(null);
      void buildLibraryAudit(currentScanJob.files).then((response) => {
        const snapshot = mergeTitleSnapshot(pending.sourceId, pending.title, response);
        libraryViewCache.set(pending.sourceId, snapshot);
        const source = sourceOptions.find((candidate) => candidate.id === pending.sourceId);
        if (source) void persistLibrarySnapshot(source.id, librarySnapshotSignature(source, webSettings.data), snapshot);
        if (mounted.current && selectedSourceRef.current === pending.sourceId) {
          setAuditResult(snapshot.auditResult);
          setArtworkGeneration(snapshot.artworkGeneration);
          setStatusText(snapshot.statusText);
        }
      }).catch((error) => {
        if (mounted.current) setStatusText(error instanceof Error ? error.message : "Title audit failed.");
      }).finally(() => {
        if (mounted.current) setIsAuditingLibraries(false);
      });
    } else if (currentScanJob.status === "Completed" && currentScanJob.id === pendingOverviewScanId) {
      setPendingOverviewScanId(null);
      setIsAuditingLibraries(true);
      setScanJobId(null);
      const sources = buildSourcesRef.current;
      void Promise.allSettled(sources.map(async (source) => {
        const files = filesForLibrarySource(currentScanJob.files, source);
        const response = await buildLibraryAudit(files);
        const snapshot = librarySnapshot(source.id, response);
        libraryViewCache.set(source.id, snapshot);
        void persistLibrarySnapshot(source.id, librarySnapshotSignature(source, webSettings.data), snapshot);
        if (mounted.current && selectedSourceRef.current === source.id) {
          setAuditResult(snapshot.auditResult);
          setArtworkGeneration(snapshot.artworkGeneration);
          setStatusText(snapshot.statusText);
        }
      })).then((results) => {
        const selectedIndex = sources.findIndex((source) => source.id === selectedSourceRef.current);
        const selectedResult = selectedIndex >= 0 ? results[selectedIndex] : undefined;
        if (mounted.current && selectedResult?.status === "rejected") {
          const error = selectedResult.reason;
          setStatusText(error instanceof Error ? error.message : "Library audit failed.");
        }
      }).finally(() => {
        if (mounted.current) setIsAuditingLibraries(false);
      });
    } else if (currentScanJob.status === "Failed" && currentScanJob.id === pendingTitleRebuild?.jobId) {
      setPendingTitleRebuild(null);
      setStatusText(currentScanJob.error || "Title rebuild failed.");
    } else if (currentScanJob.status === "Canceled" && currentScanJob.id === pendingTitleRebuild?.jobId) {
      setPendingTitleRebuild(null);
      setStatusText("Title rebuild canceled.");
    } else if (currentScanJob.status === "Failed" && currentScanJob.id === pendingOverviewScanId) {
      setPendingOverviewScanId(null);
      setStatusText(currentScanJob.error || "Library scan failed.");
    } else if (currentScanJob.status === "Canceled" && currentScanJob.id === pendingOverviewScanId) {
      setPendingOverviewScanId(null);
      setStatusText("Library scan canceled.");
    }
  }, [currentScanJob, pendingOverviewScanId, pendingTitleRebuild]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", closeOnKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", closeOnKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (sourceOptions.length === 0 || !webSettings.data) return;
    for (const source of sourceOptions) {
      if (!source.serverId || !source.libraryName) continue;
      void queryClient.prefetchQuery({
        queryKey: ["library-catalog", source.serverId, source.libraryName],
        queryFn: () => getLibraryCatalog({
          serverId: source.serverId!,
          libraryName: source.libraryName!
        }),
        staleTime: 5 * 60 * 1000,
        gcTime: Number.POSITIVE_INFINITY
      });
    }
    const rules = JSON.stringify(scanIgnoreRules(webSettings.data));
    if (rules !== libraryViewCacheRules) libraryViewCache.clear();
    libraryViewCacheRules = rules;
    let canceled = false;
    void (async () => {
      for (const source of sourceOptions) {
        if (libraryViewCache.has(source.id)) continue;
        const stored = await loadLibrarySnapshot(source.id);
        if (!canceled && stored?.signature === librarySnapshotSignature(source, webSettings.data)) {
          // Older snapshots also stored every file row; keep only what is used.
          const { auditResult, statusText, artworkGeneration } = stored.snapshot;
          libraryViewCache.set(source.id, { auditResult, statusText, artworkGeneration });
        }
      }
      if (canceled) return;
      const restored = libraryViewCache.get(selectedSourceRef.current);
      if (restored) {
        setAuditResult(restored.auditResult);
        setArtworkGeneration(restored.artworkGeneration);
        setStatusText(restored.statusText);
      }
      const missing = sourceOptions.filter((source) => !libraryViewCache.has(source.id));
      if (missing.length === 0) return;
      const key = missing.map((source) => librarySnapshotSignature(source, webSettings.data)).join(";");
      if (automaticBuildKey.current === key) return;
      automaticBuildKey.current = key;
      startLibraryBuild(false, missing);
    })();
    return () => { canceled = true; };
  }, [sourceOptions, webSettings.data?.ignoredScanFolderNames, webSettings.data?.ignoredScanFileSuffixes, queryClient]);

  const titles = useMemo(
    () => buildLibraryTitles(auditResult?.items ?? [], catalog.data?.items ?? []),
    [auditResult?.items, catalog.data?.items]
  );
  const displayedTitles = useMemo(() => {
    const query = searchText.trim().toLocaleLowerCase();
    return titles.filter((title) => {
      if (filter === "matching" && title.hasIssues) return false;
      if (filter === "mismatch" && !title.hasIssues) return false;
      if (filter === "undetermined" && title.undeterminedFilePaths.length === 0) return false;
      return !query || title.title.toLocaleLowerCase().includes(query);
    });
  }, [filter, searchText, titles]);
  const selectedTitle = titles.find((title) => title.id === selectedTitleId) ?? null;
  const checkedTitles = titles.filter((title) => checkedTitleIds.has(title.id));
  const selectedServerId = selectedSourceOption?.serverId;
  const credentialMessage = (isCredentialError(catalog.error) ? catalog.error.message : undefined)
    ?? (selectedServerId ? rejectedPosterServers[selectedServerId] : undefined);

  const toggleTitleChecked = useCallback((titleId: string) => {
    setCheckedTitleIds((current) => {
      const next = new Set(current);
      if (!next.delete(titleId)) next.add(titleId);
      return next;
    });
  }, []);

  const openPosterMenu = useCallback((event: React.MouseEvent<HTMLButtonElement>, titleId: string) => {
    event.preventDefault();
    setContextMenu({ x: event.clientX, y: event.clientY, titleId });
  }, []);

  // An <img> cannot say why it failed, so a failure asks the server, one question at a time.
  const reportServerPosterError = useCallback((serverId: string, itemId: string, error?: unknown) => {
    const remember = (reason: unknown) => {
      if (!isCredentialError(reason)) return;
      setRejectedPosterServers((current) => current[serverId] ? current : { ...current, [serverId]: reason.message });
    };
    if (error !== undefined) {
      remember(error);
      return;
    }
    if (probedPosterServers.current.has(serverId)) return;
    probedPosterServers.current.add(serverId);
    getLibraryArtwork({ serverId, itemId }).then(() => false, (reason: unknown) => {
      remember(reason);
      return isCredentialError(reason);
    }).then((rejected) => {
      // Only a refused key ends the questions; a missing poster says nothing about it.
      if (!rejected) probedPosterServers.current.delete(serverId);
    });
  }, []);

  function selectSource(id: string) {
    activateSource(id);
    setSelectedTitleId("");
    setFilter("all");
    setSearchText("");
  }

  function activateSource(id: string) {
    const cached = libraryViewCache.get(id);
    setSelectedSource(id);
    setCheckedTitleIds(new Set());
    setAuditResult(cached?.auditResult ?? null);
    setArtworkGeneration(cached?.artworkGeneration ?? 0);
    setStatusText(cached?.statusText ?? "Loading this library automatically...");
  }

  function runBuildOverview(forceRefresh: boolean) {
    if (sourceOptions.length === 0) {
      setStatusText("Configure a library first.");
      return;
    }
    setSelectedTitleId("");
    startLibraryBuild(forceRefresh);
  }

  function runSelectedLibraryBuild(forceRefresh: boolean) {
    if (!selectedSourceOption) {
      setStatusText("Choose a library first.");
      return;
    }
    setSelectedTitleId("");
    startLibraryBuild(forceRefresh, [selectedSourceOption]);
  }

  function startLibraryBuild(forceRefresh: boolean, sources = sourceOptions) {
    buildSourcesRef.current = sources;
    setStatusText(sources.length === 1 ? `Loading ${sources[0].name}...` : "Loading all configured libraries...");
    scanStart.mutate({
      sources: uniquePaths(sources.flatMap((source) => source.paths)),
      ignoredFolderNames: webSettings.data?.ignoredScanFolderNames ?? [],
      forceRefresh
    });
  }

  function rebuildTitle(title: LibraryTitle) {
    if (!selectedSourceOption || isBusy) return;
    setContextMenu(null);
    setSelectedTitleId("");
    titleScanStart.mutate({
      title,
      sourceId: selectedSourceOption.id,
      sources: titleSourcePaths(title),
      ignoredFolderNames: webSettings.data?.ignoredScanFolderNames ?? [],
      forceRefresh: true
    });
  }

  async function handoffToScan(titles: LibraryTitle[], mode: "mismatch" | "all") {
    if (handoffRunning.current) return;
    handoffRunning.current = true;
    try {
      await sendToScan(titles, mode);
    } finally {
      handoffRunning.current = false;
    }
  }

  async function sendToScan(titles: LibraryTitle[], mode: "mismatch" | "all") {
    const seasons = titles.flatMap((title) => title.seasons);
    const paths = mode === "all"
      ? uniquePaths(titles.flatMap((title) => title.allFilePaths))
      : uniquePaths(seasons.flatMap((season) => season.hasIssues ? [season.templateFilePath, ...season.issueFilePaths] : []));
    const name = titles.length === 1 ? titles[0].title : `${titles.length} titles`;
    const wanted = new Set(paths.map(normalizePath));
    const fail = (message: string) => {
      if (mounted.current) setHandoff({ sending: false, message });
    };
    setHandoff({ sending: true, message: `Sending ${name} to Scan...` });
    try {
      // The backend reads these files from its probe cache and holds them as the working set.
      await setFileSelection(paths, true);
    } catch (error) {
      fail(error instanceof Error ? error.message : "The files could not be sent to Scan.");
      return;
    }
    let scan: CurrentScanResponse;
    try {
      scan = await getCurrentScanFiles();
    } catch (error) {
      // The backend took the files; Scan picks them up when it next reads them.
      void queryClient.invalidateQueries({ queryKey: ["current-scan-files"] });
      fail(`The files were sent, but could not be loaded back: ${error instanceof Error ? error.message : "request failed"}`);
      return;
    }
    if (!mounted.current) return;
    const selectedFiles = scan.files.filter((file) => wanted.has(normalizePath(file.path)));
    if (selectedFiles.length === 0) {
      // The backend kept its working set, so Scan is untouched.
      fail(`None of ${titles.length === 1 ? "this title's" : "these titles'"} files could be read, so the scanned files were left as they were.`);
      return;
    }
    const templatePath = seasons.find((season) => season.hasIssues)?.templateFilePath
      || seasons[0]?.templateFilePath
      || selectedFiles[0].path;
    selectedFiles.sort((left, right) => {
      if (normalizePath(left.path) === normalizePath(templatePath)) return -1;
      if (normalizePath(right.path) === normalizePath(templatePath)) return 1;
      return left.path.localeCompare(right.path);
    });
    // Replace Scan's previous scan cache before navigation. Otherwise an
    // already cached or in-flight response can restore the old file list until
    // the whole browser is refreshed.
    void queryClient.cancelQueries({ queryKey: ["current-scan-files"] });
    const selectedPaths = selectedFiles.map((file) => file.path);
    queryClient.setQueryData(["current-scan-files"], scan);
    try {
      window.sessionStorage.setItem("mkvo.web.scanSources", JSON.stringify(uniquePaths(titles.flatMap(titleSourcePaths))));
    } catch {
      // The in-memory working view remains authoritative for this tab.
    }
    setWorkingView(selectedFiles, selectedPaths, templatePath);
    navigate("/dashboard/scan");
  }

  const mismatchCount = titles.filter((title) => title.hasIssues).length;
  const matchingCount = titles.length - mismatchCount;
  const undeterminedCount = titles.filter((title) => title.undeterminedFilePaths.length > 0).length;

  return (
    <div className="workspace-page flex h-full min-h-0 flex-col">
      <SectionHeader title="Library" description="Browse your media as posters, review metadata health, and send repair batches to Scan." />

      <section className="mt-4 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-[0_1.25rem_3.75rem_rgba(0,0,0,0.18)]">
        <div className="shrink-0 border-b border-border px-5 pt-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold">Media Library</h2>
              <p className="mt-1 truncate text-xs text-subtle" title={selectedSourceOption?.paths.join(" · ")}>
                {selectedSourceOption ? `${selectedSourceOption.paths.length} source path${selectedSourceOption.paths.length === 1 ? "" : "s"}` : "No library sources configured"}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative block">
                <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-subtle" />
                <input value={searchText} onChange={(event) => setSearchText(event.target.value)} placeholder="Filter titles..." aria-label="Filter library titles" className="h-9 w-56 rounded-md border border-border bg-input pl-9 pr-3 text-sm text-text outline-none placeholder:text-subtle focus:border-accent" />
              </label>
              <button type="button" onClick={() => runSelectedLibraryBuild(false)} disabled={isBusy || !selectedSourceOption} className="h-9 rounded-md bg-accent px-4 text-sm font-semibold text-window disabled:bg-button disabled:text-disabled">Rebuild Selected Library</button>
              <button type="button" onClick={() => runBuildOverview(false)} disabled={isBusy || !selectedSourceOption} className="h-9 rounded-md border border-border bg-button px-3 text-sm font-semibold text-muted hover:bg-button-hover hover:text-text disabled:text-disabled">Rebuild All</button>
              <button type="button" onClick={() => runSelectedLibraryBuild(true)} disabled={isBusy || !selectedSourceOption} className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-button px-3 text-sm font-semibold text-muted hover:bg-button-hover hover:text-text disabled:text-disabled"><RefreshCw size={14} className={isBusy ? "animate-spin" : ""} /> Force Refresh Selected</button>
              {isBusy ? <button type="button" onClick={() => scanJobId && scanCancel.mutate(scanJobId)} disabled={scanCancel.isPending} className="h-9 rounded-md border border-warning px-3 text-sm font-semibold text-warning">Cancel</button> : null}
            </div>
          </div>

          <div className="mt-4 flex items-end justify-between gap-4">
            <div className="flex min-w-0 gap-1 overflow-x-auto">
              {sourceOptions.map((source) => (
                <button key={source.id} type="button" onClick={() => selectSource(source.id)} className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold transition ${selectedSource === source.id ? "border-accent text-text" : "border-transparent text-muted hover:text-text"}`}>{source.name}</button>
              ))}
            </div>
            <div className="flex shrink-0 gap-2 pb-2 text-xs">
              <StatusCount label="Titles" value={titles.length} tone="text-text" />
              <StatusCount label="Match" value={matchingCount} tone="text-success" />
              <StatusCount label="Mismatch" value={mismatchCount} tone="text-warning" />
              <StatusCount label="Undetermined" value={undeterminedCount} tone="text-accent" />
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-3">
          <div className="flex gap-2">
            <FilterButton active={filter === "all"} onClick={() => setFilter("all")}>All</FilterButton>
            <FilterButton active={filter === "matching"} onClick={() => setFilter("matching")}>Matching</FilterButton>
            <FilterButton active={filter === "mismatch"} onClick={() => setFilter("mismatch")}>Mismatches</FilterButton>
            <FilterButton active={filter === "undetermined"} onClick={() => setFilter("undetermined")}>Undetermined</FilterButton>
            <FilterButton active={selectMode} onClick={() => setSelectMode((on) => !on)}>Select</FilterButton>
          </div>
          <div className={`truncate text-xs ${isBusy ? "text-accent" : "text-subtle"}`} title={statusText}>{statusText}</div>
        </div>
        {selectMode || checkedTitles.length ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-selected px-5 py-2 text-sm">
            <span className="font-semibold">{checkedTitles.length} selected</span>
            <button type="button" onClick={() => setCheckedTitleIds(new Set(displayedTitles.map((title) => title.id)))} className="h-8 rounded-md border border-border bg-button px-3 text-xs font-semibold text-muted hover:text-text">Select all shown</button>
            <button type="button" onClick={() => setCheckedTitleIds(new Set())} className="h-8 rounded-md border border-border bg-button px-3 text-xs font-semibold text-muted hover:text-text">Clear</button>
            {handoff.message && !selectedTitle ? <span role="status" className={`text-xs ${handoff.sending ? "text-accent" : "text-warning"}`}>{handoff.message}</span> : null}
            <button type="button" onClick={() => void handoffToScan(checkedTitles, "all")} disabled={handoff.sending || !checkedTitles.length} className="ml-auto h-8 rounded-md bg-accent px-3 text-xs font-semibold text-window disabled:bg-button disabled:text-disabled">Send all files to Scan</button>
          </div>
        ) : null}
        {credentialMessage ? (
          <div role="alert" className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-warning/10 px-5 py-2 text-xs text-warning">
            <span className="min-w-0">{credentialMessage} Media-server posters are paused.</span>
            <Link to="/settings" className="shrink-0 font-semibold underline">Open Settings</Link>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {isBusy && !auditResult ? (
            <div className="grid h-full min-h-72 place-items-center text-sm text-muted"><div className="text-center"><RefreshCw size={28} className="mx-auto mb-3 animate-spin text-accent" />{isAuditingLibraries ? "Auditing the scanned files..." : `Scanning ${progressText}`}</div></div>
          ) : displayedTitles.length > 0 ? (
            <div className="grid gap-x-5 gap-y-6 [grid-template-columns:repeat(auto-fill,minmax(9.375rem,1fr))]">
              {displayedTitles.map((title) => {
                const serverPoster = Boolean(selectedServerId && title.catalogItem?.hasPoster && !credentialMessage);
                const posterUrl = serverPoster ? libraryArtworkUrl({ serverId: selectedServerId!, itemId: title.catalogItem!.id }, artworkGeneration) : undefined;
                return <LibraryPosterCard key={title.id} title={title} checked={checkedTitleIds.has(title.id)} selecting={selectMode || checkedTitles.length > 0} selectMode={selectMode} onToggleChecked={toggleTitleChecked} serverId={selectedServerId} posterUrl={posterUrl} inlineServerPoster={serverPoster && posterUrl === undefined} artworkGeneration={artworkGeneration} onServerPosterError={reportServerPosterError} onOpen={setSelectedTitleId} onContextMenu={openPosterMenu} />;
              })}
            </div>
          ) : (
            <div className="grid h-full min-h-72 place-items-center rounded-lg border border-dashed border-border bg-panel/40 px-6 text-center text-sm text-subtle">
              {auditResult ? "No titles match the current filter." : selectedSourceOption ? "Loading this library automatically..." : "Configure a watch folder or media-server library in Settings."}
            </div>
          )}
        </div>
      </section>

      {selectedTitle ? <LibraryTitleDialog title={selectedTitle} serverId={selectedSourceOption?.serverId} sending={handoff.sending} handoffMessage={handoff.message} onClose={() => {
        setSelectedTitleId("");
        if (!handoff.sending) setHandoff({ sending: false, message: "" });
      }} onSendMismatches={() => void handoffToScan([selectedTitle], "mismatch")} onSendAll={() => void handoffToScan([selectedTitle], "all")} onRebuild={() => rebuildTitle(selectedTitle)} /> : null}
      {contextMenu ? <LibraryPosterContextMenu x={contextMenu.x} y={contextMenu.y} title={titles.find((title) => title.id === contextMenu.titleId) ?? null} disabled={isBusy} onRebuild={rebuildTitle} /> : null}
    </div>
  );
}

function isCredentialError(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.code === "credential_rejected" || error.code === "credential_insufficient");
}

/** True once the element has been on screen; without IntersectionObserver, at once. */
function useSeenOnScreen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !ref.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

type PosterCardProps = {
  title: LibraryTitle;
  checked: boolean;
  /** Select is on or some title is checked, so every checkbox stays visible. */
  selecting: boolean;
  /** Clicking the poster checks it instead of opening it. */
  selectMode: boolean;
  onToggleChecked: (titleId: string) => void;
  serverId?: string;
  /** The media-server poster as an image URL (web). */
  posterUrl?: string;
  /** Ask for the media-server poster inline, where there is no image URL (desktop). */
  inlineServerPoster: boolean;
  artworkGeneration: number;
  onOpen: (titleId: string) => void;
  onContextMenu: (event: React.MouseEvent<HTMLButtonElement>, titleId: string) => void;
  onServerPosterError: (serverId: string, itemId: string, error?: unknown) => void;
};

// Memoised so progress text and filter typing do not repaint every card; off-screen
// cards skip rendering, and the padding keeps the hover lift and ring inside their paint box.
const LibraryPosterCard = memo(function LibraryPosterCard({ title, checked, selecting, selectMode, onToggleChecked, serverId, posterUrl, inlineServerPoster, artworkGeneration, onOpen, onContextMenu, onServerPosterError }: PosterCardProps) {
  const [card, seen] = useSeenOnScreen<HTMLButtonElement>();
  const [posterFailed, setPosterFailed] = useState(false);
  const serverPoster = posterUrl && !posterFailed ? posterUrl : "";
  const artwork = useQuery({
    queryKey: ["library-artwork", serverId, title.catalogItem?.id, title.id, artworkGeneration, inlineServerPoster],
    queryFn: async () => {
      if (inlineServerPoster && serverId && title.catalogItem) {
        try {
          return await getLibraryArtwork({ serverId, itemId: title.catalogItem.id });
        } catch (error) {
          // A stale or inaccessible primary image falls through to a local poster.
          onServerPosterError(serverId, title.catalogItem.id, error);
        }
      }
      return getLibraryLocalArtwork({ folderPaths: title.seasons.map((season) => season.folderPath) });
    },
    enabled: !serverPoster && seen && title.seasons.length > 0,
    staleTime: Number.POSITIVE_INFINITY
  });
  const imageUrl = serverPoster || (artwork.data ? `data:${artwork.data.contentType};base64,${artwork.data.dataBase64}` : "");
  const onImageError = serverPoster && serverId && title.catalogItem
    ? () => {
      setPosterFailed(true);
      onServerPosterError(serverId, title.catalogItem!.id);
    }
    : undefined;
  return (
    <div className="group/card relative grid min-w-0">
      <button ref={card} type="button" onClick={() => (selectMode ? onToggleChecked : onOpen)(title.id)} onContextMenu={(event) => onContextMenu(event, title.id)} className="group -m-1 min-w-0 select-none p-1 text-left [contain-intrinsic-size:auto_9.875rem_auto_18.5rem] [content-visibility:auto]" title={title.title} aria-label={selectMode ? `Select ${title.title}` : `Open ${title.title} library details`} aria-pressed={selectMode ? checked : undefined}>
        <div className={`relative aspect-[2/3] overflow-hidden rounded-xl bg-[#64748B] ${checked ? "ring-2 ring-accent" : "ring-1 ring-border"} transition duration-150 group-hover:-translate-y-1 group-hover:ring-2 group-hover:ring-accent group-focus-visible:ring-2 group-focus-visible:ring-accent`}>
          {imageUrl ? <img src={imageUrl} alt={`${title.title} poster`} loading="lazy" onError={onImageError} className="h-full w-full object-cover" /> : <div className="grid h-full place-items-center bg-[#64748B] px-4 text-center text-xs font-bold uppercase tracking-wider text-white"><div><Film size={34} className="mx-auto mb-3 opacity-80" />No poster found</div></div>}
          <div className="absolute inset-x-0 bottom-0 flex flex-wrap gap-1 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-2 pb-2 pt-10">
            <span className={`inline-flex rounded-md px-2 py-1 text-[0.6875rem] font-semibold uppercase tracking-wide ${title.hasIssues ? "bg-warning/20 text-warning" : "bg-success/20 text-success"}`}>{title.hasIssues ? `Mismatch · ${title.mismatchFileCount}` : "Match"}</span>
            {title.undeterminedFilePaths.length ? <span className="inline-flex rounded-md bg-accent/20 px-2 py-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-accent" title="Files with an audio or subtitle track of undetermined language">Und · {title.undeterminedFilePaths.length}</span> : null}
          </div>
        </div>
        <div className="mt-2 px-0.5"><div className="truncate text-sm font-semibold text-text">{title.title}</div><div className="mt-0.5 truncate text-xs text-subtle">{title.catalogItem?.year ? `${title.catalogItem.year} · ` : ""}{title.seasons.length} season{title.seasons.length === 1 ? "" : "s"} · {title.fileCount} files</div></div>
      </button>
      <input type="checkbox" checked={checked} onChange={() => onToggleChecked(title.id)} aria-label={`Select ${title.title}`} className={`absolute left-2.5 top-2.5 h-5 w-5 cursor-pointer rounded accent-[var(--color-accent)] shadow-[0_0_0_3px_rgba(0,0,0,0.6)] transition focus:opacity-100 group-hover/card:opacity-100 pointer-coarse:opacity-100 ${checked || selecting ? "opacity-100" : "opacity-0"}`} />
    </div>
  );
});

function LibraryPosterContextMenu({ x, y, title, disabled, onRebuild }: { x: number; y: number; title: LibraryTitle | null; disabled: boolean; onRebuild: (title: LibraryTitle) => void }) {
  if (!title) return null;
  return (
    <div role="menu" aria-label={`${title.title} actions`} onMouseDown={(event) => event.stopPropagation()} style={{ left: Math.max(8, Math.min(x, window.innerWidth - 224)), top: Math.max(8, Math.min(y, window.innerHeight - 180)) }} className="fixed z-[60] min-w-52 overflow-hidden rounded-lg border border-border bg-card p-1 shadow-[0_0.75rem_2.5rem_rgba(0,0,0,0.45)]">
      <button type="button" role="menuitem" disabled={disabled} onClick={() => onRebuild(title)} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-text hover:bg-button-hover disabled:text-disabled">
        <RefreshCw size={15} /> Rebuild this title
      </button>
    </div>
  );
}

function LibraryTitleDialog({ title, serverId, sending, handoffMessage, onClose, onSendMismatches, onSendAll, onRebuild }: { title: LibraryTitle; serverId?: string; sending: boolean; handoffMessage: string; onClose: () => void; onSendMismatches: () => void; onSendAll: () => void; onRebuild: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section role="dialog" aria-modal="true" aria-label={`${title.title} library details`} className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div className="min-w-0"><div className="flex items-center gap-2"><h2 className="truncate text-xl font-semibold">{title.title}</h2><span className={`shrink-0 rounded-md px-2 py-1 text-[0.6875rem] font-semibold uppercase tracking-wide ${title.hasIssues ? "bg-warning/20 text-warning" : "bg-success/20 text-success"}`}>{title.hasIssues ? "Mismatch" : "Match"}</span></div><p className="mt-1 text-sm text-muted">{title.seasons.length} season{title.seasons.length === 1 ? "" : "s"} · {title.fileCount} files · {title.mismatchFileCount} mismatched{title.undeterminedFilePaths.length ? ` · ${title.undeterminedFilePaths.length} undetermined` : ""}{serverId && title.catalogItem?.hasPoster ? " · Media-server artwork" : ""}</p></div>
          <button type="button" onClick={onClose} aria-label="Close library details" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-button-hover hover:text-text"><X size={17} /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          <div className="grid grid-cols-3 gap-3"><SummaryCard label="Seasons" value={title.seasons.length} /><SummaryCard label="Files" value={title.fileCount} /><SummaryCard label="Mismatch files" value={title.mismatchFileCount} tone={title.hasIssues ? "text-warning" : "text-success"} /></div>
          <button type="button" onClick={onRebuild} className="mobile-file-actions mt-3 rounded-md border border-border px-3">Rebuild title overview</button>
          <div className="mt-5 space-y-3">
            {title.seasons.map((season) => (
              <section key={season.folderPath} className="rounded-lg border border-border bg-panel p-4">
                <div className="flex items-center justify-between gap-3"><div className="flex items-center gap-2 font-semibold">{season.hasIssues ? <AlertTriangle size={15} className="text-warning" /> : <CheckCircle2 size={15} className="text-success" />}{seasonLabel(season)}</div><span className={`rounded-md px-2 py-1 text-[0.6875rem] font-semibold uppercase tracking-wide ${season.hasIssues ? "bg-warning/20 text-warning" : "bg-success/20 text-success"}`}>{season.hasIssues ? `${season.issueFilePaths.length} mismatch` : "Match"}</span></div>
                <div className="mt-3 grid gap-2 text-xs md:grid-cols-3"><ProfileValue label="Video" value={season.standardVideo} /><ProfileValue label="Audio" value={season.standardAudio} /><ProfileValue label="Subtitles" value={season.standardSubtitles} /></div>
                <div className="mt-3 text-xs text-subtle">Template: <span className="text-template">{season.templateFileName}</span></div>
                {season.issues.length ? <ul className="mt-3 space-y-1.5 text-sm text-warning">{season.issues.map((issue, index) => <li key={`${issue}-${index}`}>• {issue}</li>)}</ul> : <div className="mt-3 text-sm text-success">All scanned files match this season’s metadata profile.</div>}
                {season.undeterminedFilePaths.length ? <div className="mt-3"><div className="text-xs font-semibold uppercase tracking-wide text-accent">Undetermined language · {season.undeterminedFilePaths.length}</div><ul className="mt-1.5 space-y-1 text-sm text-muted">{season.undeterminedFilePaths.map((path) => <li key={path} className="break-all" title={path}>{folderName(path)}</li>)}</ul></div> : null}
              </section>
            ))}
          </div>
        </div>
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-4">{handoffMessage ? <span role="status" className={`mr-auto text-sm ${sending ? "text-accent" : "text-warning"}`}>{handoffMessage}</span> : null}<button type="button" onClick={onClose} className="h-9 rounded-md border border-border bg-button px-4 text-sm font-semibold text-muted hover:bg-button-hover hover:text-text">Close</button><button type="button" onClick={onSendMismatches} disabled={sending || !title.hasIssues} className="h-9 rounded-md border border-warning bg-button px-4 text-sm font-semibold text-warning hover:bg-button-hover disabled:border-border disabled:text-disabled">Send mismatches + template to Scan</button><button type="button" onClick={onSendAll} disabled={sending} className="h-9 rounded-md bg-accent px-4 text-sm font-semibold text-window disabled:bg-button disabled:text-disabled">Send all files to Scan</button></footer>
      </section>
    </div>
  );
}

function FilterButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button type="button" aria-pressed={active} onClick={onClick} className={`h-8 rounded-md border px-3 text-xs font-semibold ${active ? "border-accent bg-selected text-text" : "border-border bg-button text-muted hover:text-text"}`}>{children}</button>;
}
function StatusCount({ label, value, tone }: { label: string; value: number; tone: string }) {
  return <span className="rounded-md border border-border bg-panel px-2 py-1 text-subtle">{label} <strong className={tone}>{value}</strong></span>;
}
function SummaryCard({ label, value, tone = "text-text" }: { label: string; value: number; tone?: string }) {
  return <div className="rounded-lg border border-border bg-panel p-3"><div className="text-xs text-subtle">{label}</div><div className={`mt-1 text-2xl font-semibold ${tone}`}>{value}</div></div>;
}
function ProfileValue({ label, value }: { label: string; value: string }) {
  return <div className="rounded-md bg-input p-2"><div className="font-semibold uppercase tracking-wide text-subtle">{label}</div><div className="mt-1 break-words text-muted">{value || "Unknown"}</div></div>;
}

export type LibrarySourceOption = { id: string; name: string; paths: string[]; serverId?: string; libraryName?: string; mediaType?: string };

export function librarySourceOptions(settings: WebSettings | undefined): LibrarySourceOption[] {
  if (!settings) return [];
  const roots: LibrarySourceOption[] = settings.watchFolders.map((path) => ({ id: `watch:${normalizePath(path)}`, name: folderName(path) || "Watch Folder", paths: [path] })).filter((root) => root.paths[0].trim());
  const grouped = new Map<string, LibrarySourceOption>();
  for (const server of settings.mediaServers) {
    for (const library of server.libraries) {
      if (!library.isEnabled || !library.containerPath.trim()) continue;
      const groupKey = `${server.id}:${library.name.trim().toLowerCase()}`;
      const current = grouped.get(groupKey);
      if (current) {
        if (!current.paths.some((path) => normalizePath(path) === normalizePath(library.containerPath))) current.paths.push(library.containerPath);
      } else {
        grouped.set(groupKey, { id: `media:${groupKey}`, name: library.name, paths: [library.containerPath], serverId: server.id, libraryName: library.name, mediaType: library.type });
      }
    }
  }
  return [...roots, ...grouped.values()];
}

export type LibraryTitle = { id: string; title: string; catalogItem?: LibraryCatalogItem; seasons: LibraryAuditRow[]; fileCount: number; mismatchFileCount: number; hasIssues: boolean; allFilePaths: string[]; undeterminedFilePaths: string[] };

export function buildLibraryTitles(rows: LibraryAuditRow[], catalogItems: LibraryCatalogItem[]): LibraryTitle[] {
  const catalogByTitle = new Map(catalogItems.map((item) => [titleKey(item.title), item]));
  const grouped = new Map<string, LibraryTitle>();
  for (const row of rows) {
    const title = auditTitle(row);
    const key = titleKey(title);
    const current = grouped.get(key) ?? { id: key || normalizePath(row.folderPath), title, catalogItem: catalogByTitle.get(key), seasons: [], fileCount: 0, mismatchFileCount: 0, hasIssues: false, allFilePaths: [], undeterminedFilePaths: [] };
    current.seasons.push(row);
    current.fileCount += row.fileCount;
    current.mismatchFileCount += row.issueFilePaths.length;
    current.hasIssues ||= row.hasIssues;
    current.allFilePaths.push(...row.allFilePaths);
    current.undeterminedFilePaths.push(...row.undeterminedFilePaths);
    grouped.set(key, current);
  }
  return [...grouped.values()].map((title) => ({ ...title, allFilePaths: uniquePaths(title.allFilePaths), seasons: [...title.seasons].sort((left, right) => seasonLabel(left).localeCompare(seasonLabel(right), undefined, { numeric: true })) })).sort((left, right) => left.title.localeCompare(right.title, undefined, { numeric: true }));
}

function auditTitle(row: LibraryAuditRow) {
  const folder = folderName(row.folderPath);
  if (isSeasonFolderName(folder)) {
    const parent = folderName(parentPath(row.folderPath));
    if (parent) return parent;
  }
  const label = row.folderName.split(" / ")[0]?.trim();
  if (label) return stripSeasonSuffix(label);
  return isSeasonFolderName(folder) ? folderName(parentPath(row.folderPath)) : stripSeasonSuffix(folder) || "Library item";
}
function seasonLabel(row: LibraryAuditRow) {
  const parts = row.folderName.split(" / ");
  const reported = parts[1]?.trim();
  return reported && reported.toLocaleLowerCase() !== "movie/single folder"
    ? reported
    : folderName(row.folderPath) || "Movie";
}
function stripSeasonSuffix(value: string) {
  return value.replace(/\s*(?:[-_.]\s*)?(?:season\s*|s)\d+\s*$/i, "").trim() || value.trim();
}
function isSeasonFolderName(value: string) {
  return /(?:^|\s|[-_.])(?:season\s*|s)\d+\s*$/i.test(value.trim());
}
function titleKey(value: string) {
  return value.normalize("NFKD").toLocaleLowerCase().replace(/\s*\(\d{4}\)\s*$/, "").replace(/[^\p{L}\p{N}]+/gu, "").trim();
}
function normalizePath(path: string) {
  return path.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLocaleLowerCase();
}
function filesForLibrarySource(files: MediaFileRow[], source: LibrarySourceOption) {
  const roots = source.paths.map(normalizePath);
  return files.filter((file) => {
    const path = normalizePath(file.path);
    return roots.some((root) => path === root || path.startsWith(`${root}/`));
  });
}
function librarySnapshot(sourceId: string, response: LibraryAuditResponse): LibraryViewSnapshot {
  return {
    auditResult: response,
    statusText: `Library ready: ${response.summary.groups} season/folder groups, ${response.summary.files} files, ${response.summary.issueGroups} warning groups.`,
    artworkGeneration: (libraryViewCache.get(sourceId)?.artworkGeneration ?? 0) + 1
  };
}
function mergeTitleSnapshot(sourceId: string, title: LibraryTitle, response: LibraryAuditResponse): LibraryViewSnapshot {
  const previous = libraryViewCache.get(sourceId);
  const roots = title.seasons.map((season) => normalizePath(season.folderPath));
  const isInTitle = (path: string) => {
    const normalized = normalizePath(path);
    return roots.some((root) => normalized === root || normalized.startsWith(`${root}/`));
  };
  const items = [
    ...(previous?.auditResult.items ?? []).filter((row) => !isInTitle(row.folderPath)),
    ...response.items
  ];
  const issueGroups = items.filter((row) => row.hasIssues).length;
  return {
    auditResult: {
      items,
      summary: {
        groups: items.length,
        files: items.reduce((total, row) => total + row.fileCount, 0),
        issueGroups,
        standardGroups: items.length - issueGroups
      }
    },
    statusText: `${title.title} rebuilt: ${response.summary.files} files, ${response.summary.issueGroups} warning groups.`,
    artworkGeneration: (previous?.artworkGeneration ?? 0) + 1
  };
}
function titleSourcePaths(title: LibraryTitle) {
  return uniquePaths(title.seasons.map((season) => {
    const folder = folderName(season.folderPath);
    return isSeasonFolderName(folder) ? parentPath(season.folderPath) : season.folderPath;
  }));
}
function uniquePaths(paths: string[]) {
  const seen = new Set<string>();
  return paths.filter((path) => {
    if (!path.trim()) return false;
    const key = normalizePath(path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function folderName(path: string) {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
}
function parentPath(path: string) {
  const clean = path.replace(/[\\/]+$/, "");
  const index = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return index > 0 ? clean.slice(0, index) : "";
}

const librarySnapshotDatabaseName = "mkvo-library-cache";
const librarySnapshotStoreName = "snapshots";

function librarySnapshotSignature(source: LibrarySourceOption, settings: WebSettings | undefined) {
  const paths = source.paths.map(normalizePath).sort();
  // `audit` names the row shape, so snapshots saved before a field was added are rebuilt.
  return JSON.stringify({ id: source.id, paths, ...scanIgnoreRules(settings), audit: 2 });
}

function scanIgnoreRules(settings: WebSettings | undefined) {
  const normalized = (values: string[] = []) => values.map((value) => value.trim().toLocaleLowerCase()).filter(Boolean).sort();
  return { ignored: normalized(settings?.ignoredScanFolderNames), ignoredEndings: normalized(settings?.ignoredScanFileSuffixes) };
}

function openLibrarySnapshotDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const request = indexedDB.open(librarySnapshotDatabaseName, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(librarySnapshotStoreName)) {
        request.result.createObjectStore(librarySnapshotStoreName);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

async function loadLibrarySnapshot(sourceId: string): Promise<PersistedLibraryViewSnapshot | null> {
  const database = await openLibrarySnapshotDatabase();
  if (!database) return null;
  return new Promise((resolve) => {
    const transaction = database.transaction(librarySnapshotStoreName, "readonly");
    const request = transaction.objectStore(librarySnapshotStoreName).get(sourceId);
    request.onsuccess = () => resolve((request.result as PersistedLibraryViewSnapshot | undefined) ?? null);
    request.onerror = () => resolve(null);
    transaction.oncomplete = () => database.close();
    transaction.onabort = () => database.close();
  });
}

async function persistLibrarySnapshot(sourceId: string, signature: string, snapshot: LibraryViewSnapshot): Promise<void> {
  const database = await openLibrarySnapshotDatabase();
  if (!database) return;
  await new Promise<void>((resolve) => {
    const transaction = database.transaction(librarySnapshotStoreName, "readwrite");
    transaction.objectStore(librarySnapshotStoreName).put({ signature, snapshot } satisfies PersistedLibraryViewSnapshot, sourceId);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      resolve();
    };
    transaction.onabort = () => {
      database.close();
      resolve();
    };
  });
}
