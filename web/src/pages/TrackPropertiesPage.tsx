import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  buildPropEditPreview,
  getCurrentScanFiles,
  getWebSettings,
  MediaFileRow,
  PropEditPreviewRequest,
  PropEditPreviewResponse,
  PropEditTemplateResponse,
  PropEditTrackConfigRow,
  startPropEditApply
} from "../api";
import { ConfirmModal } from "../components/ConfirmModal";
import { FileSelectionTable } from "../components/FileSelectionTable";
import { OperationShell } from "../components/OperationShell";
import type { PreviewSummaryRow } from "../components/PreviewSummaryModal";
import { describeTrackTargets } from "../lib/templateMatch";
import { useFileSelection } from "../state/useFileSelection";
import { useMediaLibrary } from "../state/MediaLibraryContext";
import { propEditTemplateKey, usePropEditTemplate } from "../state/propEditTemplate";
import { blockedFilesText, useOperationRun } from "../state/useOperationRun";

type TitleMode = "keep" | "remove" | "file" | "episode_title" | "custom";
type TrackType = "audio" | "subtitle";

const audioNamePresets = ["English", "Japanese", "Commentary"];
const subtitleNamePresets = ["Dialogue", "English", "English Forced", "English SDH", "Signs & Songs", "Fansub"];
const languagePresets = ["eng", "jpn", "kor", "und"];
const configurationStorageKey = "mkvo.web.trackPropertiesConfiguration";
const configurationVersion = 9;
const metadataTrackNameValue = "__mkvo_metadata_track_name__";
const channelTrackNameValue = "__mkvo_channel_track_name__";
const codecChannelTrackNameValue = "__mkvo_codec_channel_track_name__";

/** The editable audio and subtitle tracks of the template, or of one file. */
type TrackSet = {
  audioTracks: PropEditTrackConfigRow[];
  subtitleTracks: PropEditTrackConfigRow[];
  defaultAudio: string;
  forcedAudio: string;
  defaultSubtitle: string;
  forcedSubtitle: string;
  customTrackKeys: string[];
};

type Presets = { audio: string[]; subtitle: string[]; language: string[] };

/** One file's rows, with the track state they were read from. */
type FileTrackSet = { signature: string; tracks: TrackSet };

function fileSignature(file: MediaFileRow) {
  return propEditTemplateKey(file.path, [file])[2];
}

const emptyTrackSet: TrackSet = {
  audioTracks: [],
  subtitleTracks: [],
  defaultAudio: "Keep existing",
  forcedAudio: "None",
  defaultSubtitle: "Keep existing",
  forcedSubtitle: "None",
  customTrackKeys: []
};

function trackSetFromTemplate(template: PropEditTemplateResponse): TrackSet {
  return {
    audioTracks: template.audioTracks,
    subtitleTracks: template.subtitleTracks,
    defaultAudio: template.defaultAudio || "Keep existing",
    forcedAudio: template.forcedAudio || "None",
    defaultSubtitle: template.defaultSubtitle || "Keep existing",
    forcedSubtitle: template.forcedSubtitle || "None",
    customTrackKeys: []
  };
}

type StoredTrackPropertiesConfiguration = {
  configurationVersion?: number;
  scanUpdatedUtc: string | null;
  templatePath: string;
  containerMode: TitleMode;
  customContainerTitle: string;
  videoMode: TitleMode;
  customVideoTitle: string;
  videoLanguageEnabled: boolean;
  videoLanguage: string;
  defaultVideo: string;
  tracks: TrackSet;
  perFile: boolean;
  fileTracks: Record<string, FileTrackSet>;
};

function readStoredConfiguration(): StoredTrackPropertiesConfiguration | null {
  try {
    const value = sessionStorage.getItem(configurationStorageKey);
    if (!value) return null;
    const stored = JSON.parse(value) as StoredTrackPropertiesConfiguration & TrackSet;
    // Version 8 kept the template's rows at the top level.
    if (stored.configurationVersion !== 8) return stored;
    const { audioTracks, subtitleTracks, defaultAudio, forcedAudio, defaultSubtitle, forcedSubtitle, customTrackKeys, ...rest } = stored;
    return {
      ...rest,
      configurationVersion,
      tracks: { audioTracks, subtitleTracks, defaultAudio, forcedAudio, defaultSubtitle, forcedSubtitle, customTrackKeys },
      perFile: false,
      fileTracks: {}
    };
  } catch {
    return null;
  }
}

export function TrackPropertiesPage() {
  const { files, templateFilePath, setTemplateFilePath, syncFromBackend } = useMediaLibrary();
  const currentScan = useQuery({ queryKey: ["current-scan-files"], queryFn: getCurrentScanFiles });
  const settings = useQuery({ queryKey: ["web-settings"], queryFn: getWebSettings });
  const [initialConfiguration] = useState(readStoredConfiguration);
  const storedConfiguration = useRef(initialConfiguration);
  const currentVersion = initialConfiguration?.configurationVersion === configurationVersion;
  const [templatePath, setTemplatePath] = useState(initialConfiguration?.templatePath ?? "");
  const [containerMode, setContainerMode] = useState<TitleMode>(initialConfiguration?.containerMode ?? "keep");
  const [customContainerTitle, setCustomContainerTitle] = useState(initialConfiguration?.customContainerTitle ?? "");
  const [videoMode, setVideoMode] = useState<TitleMode>(initialConfiguration?.videoMode ?? "keep");
  const [customVideoTitle, setCustomVideoTitle] = useState(initialConfiguration?.customVideoTitle ?? "");
  const [videoLanguageEnabled, setVideoLanguageEnabled] = useState(initialConfiguration?.videoLanguageEnabled ?? false);
  const [videoLanguage, setVideoLanguage] = useState(initialConfiguration?.videoLanguage ?? "und");
  const [defaultVideo, setDefaultVideo] = useState(initialConfiguration?.defaultVideo ?? "Keep existing");
  const [template, setTemplate] = useState<PropEditTemplateResponse | null>(null);
  const [tracks, setTracks] = useState<TrackSet>(emptyTrackSet);
  // Per-file mode edits each selected file's own tracks instead of the template's.
  const [perFile, setPerFile] = useState(currentVersion && initialConfiguration!.perFile);
  // Per-file rows, dropped once their file's tracks change.
  const [storedFileTracks, setStoredFileTracks] = useState<Record<string, FileTrackSet>>(() => currentVersion ? initialConfiguration!.fileTracks : {});
  const [configurationReady, setConfigurationReady] = useState(false);
  // Holds the request, its plan and the differing files as they were when Apply was pressed.
  const [pendingApply, setPendingApply] = useState<{ request: PropEditPreviewRequest; plan: PropEditPreviewResponse; rows: PreviewSummaryRow[] } | null>(null);
  const run = useOperationRun<PropEditPreviewRequest, PropEditPreviewResponse>({
    label: "Edit Tracks",
    initialStatus: "Scan files first, then select a template.",
    preview: buildPropEditPreview,
    apply: startPropEditApply,
    resultOf: (job) => job.propEditResult,
    startedText: (total) => `Applying ${total} track property edit(s)...`,
    noChangesText: "No changes are needed for the selected files.",
    blockedText: (plan) => blockedFilesText(plan.skipped),
    cancelingText: "Canceling property edit job...",
    reusePreview: true
  });
  const { setStatus: setStatusText, setPreviewResult, previewResult } = run;

  useEffect(() => {
    if (!currentScan.data) return;
    syncFromBackend(currentScan.data);
  }, [currentScan.data]);

  const mkvFiles = useMemo(() => files.filter((file) => file.extension.toLowerCase() === ".mkv"), [files]);
  const fileTracks = useMemo(() => {
    const current: Record<string, TrackSet> = {};
    for (const file of mkvFiles) {
      const stored = storedFileTracks[file.path];
      if (stored?.signature === fileSignature(file)) current[file.path] = stored.tracks;
    }
    return current;
  }, [mkvFiles, storedFileTracks]);

  useEffect(() => {
    // The shared template can be any scanned file; only an MKV can be edited.
    const sharedTemplate = mkvFiles.some((file) => file.path === templateFilePath) ? templateFilePath : "";
    const currentTemplate = mkvFiles.some((file) => file.path === templatePath) ? templatePath : "";
    const nextTemplate = sharedTemplate || currentTemplate || mkvFiles[0]?.path || "";
    if (nextTemplate !== templatePath) setTemplatePath(nextTemplate);
    if (nextTemplate && nextTemplate !== templateFilePath) setTemplateFilePath(nextTemplate);
  }, [mkvFiles, templateFilePath, templatePath]);

  const templateFile = useMemo(() => mkvFiles.find((file) => file.path === templatePath) ?? null, [mkvFiles, templatePath]);

  // Per-file mode has no template, so nothing is preselected or flagged as differing.
  const selectionTemplate = perFile ? null : templateFile;
  // Page-local: selections made in Rename, Mux/Remux, or the library do not narrow this workflow.
  const selection = useFileSelection(mkvFiles, selectionTemplate);
  const selectedMkvPaths = selection.selectedPaths;
  const nonMkvCount = files.length - mkvFiles.length;

  // Cached and warmed while the library loads, so arriving here usually finds
  // the tracks already read rather than starting the read.
  const templateLoad = usePropEditTemplate(templatePath, files);

  // Seeds the editable copies from whatever the cache holds. The query returns
  // the same object until the template genuinely changes, so this does not
  // clobber edits in progress; when it does change, re-seeding is exactly the
  // reload that reflects it.
  const loadedTemplate = templateLoad.data;
  // The editable tracks lag a newly chosen template until its read lands.
  const templateReady = template !== null && template === loadedTemplate && !templateLoad.isFetching;
  useEffect(() => {
    if (!loadedTemplate) return;
    const stored = storedConfiguration.current;
    const canRestore = Boolean(
      stored
      && stored.configurationVersion === configurationVersion
      && stored.scanUpdatedUtc === (currentScan.data?.updatedUtc ?? null)
      && stored.templatePath === loadedTemplate.templatePath
    );

    setTemplate(loadedTemplate);
    setTracks(canRestore ? stored!.tracks : trackSetFromTemplate(loadedTemplate));
    setContainerMode(canRestore ? stored!.containerMode : "keep");
    setCustomContainerTitle(canRestore ? stored!.customContainerTitle : "");
    setVideoMode(canRestore ? stored!.videoMode : "keep");
    setCustomVideoTitle(canRestore ? stored!.customVideoTitle : "");
    setVideoLanguageEnabled(canRestore ? stored!.videoLanguageEnabled ?? false : false);
    setVideoLanguage(canRestore ? stored!.videoLanguage || "und" : "und");
    setDefaultVideo(canRestore ? stored!.defaultVideo || "Keep existing" : "Keep existing");
    storedConfiguration.current = canRestore ? stored : null;
    setPreviewResult(null);
    setConfigurationReady(true);
    setStatusText(`Template loaded: ${loadedTemplate.templateFileName}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedTemplate, currentScan.data?.updatedUtc]);

  useEffect(() => {
    if (!currentScan.data) return;
    if (!currentScan.data.updatedUtc || currentScan.data.files.length === 0) {
      try {
        sessionStorage.removeItem(configurationStorageKey);
      } catch {
        // Persistence is a convenience; track editing still works without it.
      }
      storedConfiguration.current = null;
      setConfigurationReady(false);
      return;
    }
    if (!configurationReady || !template) return;

    const value: StoredTrackPropertiesConfiguration = {
      configurationVersion,
      scanUpdatedUtc: currentScan.data.updatedUtc,
      templatePath,
      containerMode,
      customContainerTitle,
      videoMode,
      customVideoTitle,
      videoLanguageEnabled,
      videoLanguage,
      defaultVideo,
      tracks,
      perFile,
      fileTracks: storedFileTracks
    };
    try {
      sessionStorage.setItem(configurationStorageKey, JSON.stringify(value));
    } catch {
      // Persistence is a convenience; track editing still works without it.
    }
  }, [
    currentScan.data, configurationReady, template, templatePath, containerMode, customContainerTitle, videoMode, customVideoTitle,
    videoLanguageEnabled, videoLanguage, defaultVideo, tracks, perFile, storedFileTracks
  ]);

  useEffect(() => {
    if (!templateLoad.error) return;
    setStatusText(
      templateLoad.error instanceof Error ? templateLoad.error.message : "Template load failed."
    );
  }, [templateLoad.error, setStatusText]);

  const selectedFiles = useMemo(() => {
    const selected = new Set(selectedMkvPaths);
    return mkvFiles.filter((file) => selected.has(file.path));
  }, [mkvFiles, selectedMkvPaths]);
  const perFileReady = selectedMkvPaths.every((path) => fileTracks[path]);
  const tracksReady = perFile ? perFileReady : templateReady;

  function buildRequest(): PropEditPreviewRequest {
    // In per-file mode every selected file carries its own rows, so none are shared.
    const shared = perFile ? emptyTrackSet : tracks;
    return {
      files,
      selectedPaths: selectedMkvPaths,
      templatePath,
      containerTitleMode: containerMode,
      customContainerTitle,
      videoTitleMode: videoMode,
      customVideoTitle,
      videoTrackLanguage: videoLanguageEnabled ? videoLanguage.trim() || "und" : null,
      selectedDefaultVideo: defaultVideo,
      audioTracks: shared.audioTracks,
      subtitleTracks: shared.subtitleTracks,
      selectedDefaultAudio: shared.defaultAudio,
      selectedForcedAudio: shared.forcedAudio,
      selectedDefaultSubtitle: shared.defaultSubtitle,
      selectedForcedSubtitle: shared.forcedSubtitle,
      fileTracks: perFile ? selectedMkvPaths.map((path) => {
        const own = fileTracks[path];
        return {
          path,
          audioTracks: own.audioTracks,
          subtitleTracks: own.subtitleTracks,
          selectedDefaultAudio: own.defaultAudio,
          selectedForcedAudio: own.forcedAudio,
          selectedDefaultSubtitle: own.defaultSubtitle,
          selectedForcedSubtitle: own.forcedSubtitle
        };
      }) : []
    };
  }

  // Edits go by position within a track type, so show where they land in files that differ.
  const differingRows = useMemo(() => {
    if (!templateFile || perFile) return [];
    const audioLabels = tracks.audioTracks.map((track) => track.trackLabel);
    const subtitleLabels = tracks.subtitleTracks.map((track) => track.trackLabel);
    const selected = new Set(selectedMkvPaths);
    return mkvFiles
      .filter((file) => selection.differingPaths.has(file.path) && selected.has(file.path))
      .map((file) => ({
        key: file.path,
        title: file.fileName,
        detail: [...describeTrackTargets(file, templateFile, "audio", audioLabels), ...describeTrackTargets(file, templateFile, "subtitle", subtitleLabels)].join("\n")
      }));
  }, [mkvFiles, templateFile, perFile, selection.differingPaths, selectedMkvPaths, tracks]);

  function runPreview() {
    if (mkvFiles.length === 0) {
      setStatusText("Edit Tracks requires scanned MKV files. MP4 files can be inspected and renamed, but cannot be edited with mkvpropedit.");
      return;
    }

    if (!tracksReady) {
      setStatusText(perFile ? "Wait until the tracks of every selected file have loaded." : "Select and load a scanned MKV template file first.");
      return;
    }

    // The backend reads an empty selection as every file.
    if (selectedMkvPaths.length === 0) return;
    run.preview(buildRequest());
  }

  function runApply() {
    if (selectedMkvPaths.length === 0 || !tracksReady) return;
    const request = buildRequest();
    const rows = differingRows;
    void run.apply(request, (plan) => {
      if (rows.length === 0) return true;
      setPendingApply({ request, plan, rows });
      return false;
    });
  }

  const presets: Presets = {
    audio: settings.data?.audioNamePresets?.length ? settings.data.audioNamePresets : audioNamePresets,
    subtitle: settings.data?.subtitleNamePresets?.length ? settings.data.subtitleNamePresets : subtitleNamePresets,
    language: settings.data?.languagePresets?.length ? settings.data.languagePresets : languagePresets
  };

  return (
    <OperationShell
      title="Edit Tracks"
      description="Edit container, track title, language, default, and forced flags."
      run={run}
      canRun={selectedMkvPaths.length > 0 && tracksReady}
      onPreview={runPreview}
      onApply={runApply}
      selectedText={`${selectedMkvPaths.length} files selected`}
      hiddenSelected={selectedMkvPaths.filter(selection.isHidden).length}
      initialSplit={50}
      options={<>
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Track Options</h2>
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">Configure container title, video track name, and property edit behavior.</p>

            <label className="mt-3 flex items-center gap-2 text-sm text-text">
              <input type="checkbox" checked={perFile} onChange={(event) => setPerFile(event.target.checked)} />
              Edit each file separately
            </label>
            {perFile ? (
              <div className="mt-1 text-[0.6875rem] text-muted">Each selected file shows its own audio and subtitle tracks.</div>
            ) : <>
              <label htmlFor="track-properties-template" className="mt-3 block text-xs font-semibold text-muted">Template File</label>
              <select id="track-properties-template" value={templatePath} onChange={(event) => {
                const nextTemplate = event.target.value;
                setTemplatePath(nextTemplate);
                setTemplateFilePath(nextTemplate);
              }} className="mt-1.5 h-9 w-full rounded-md border border-border bg-input px-3 text-sm text-text outline-none focus:border-accent">
                {mkvFiles.length === 0 ? <option value="">No MKV files scanned</option> : mkvFiles.map((file) => <option key={file.path} value={file.path}>{file.fileName}</option>)}
              </select>
              <div className="mt-1 text-[0.6875rem] text-muted">Uses template track order; validates before editing.</div>
            </>}
            {nonMkvCount > 0 ? (
              <div className="mt-2 rounded-md border border-warning bg-input p-2 text-xs leading-5 text-warning">
                {nonMkvCount} non-MKV file(s) are excluded. Edit Tracks uses mkvpropedit and supports MKV files only.
              </div>
            ) : null}

            <TitleModeGroup
              title="Container Title"
              value={containerMode}
              onChange={setContainerMode}
              customValue={customContainerTitle}
              onCustomChange={setCustomContainerTitle}
              labels={{ remove: "Remove title", keep: "Keep existing", file: "Use file name", episode_title: "Use episode title", custom: "Custom title" }}
            />
            <TitleModeGroup
              title="Video Track Name"
              value={videoMode}
              onChange={setVideoMode}
              customValue={customVideoTitle}
              onCustomChange={setCustomVideoTitle}
              labels={{ remove: "Remove video name", keep: "Keep existing", file: "Use file name", episode_title: "Use episode title", custom: "Custom name" }}
            />

            <label className="mt-3 block text-xs font-semibold text-muted" htmlFor="video-default-flag">Set video default flag</label>
            <select
              id="video-default-flag"
              value={defaultVideo}
              onChange={(event) => setDefaultVideo(event.target.value)}
              className="mt-2 h-9 w-full rounded-md border border-border bg-input px-3 text-sm text-text outline-none focus:border-accent"
            >
              {["Keep existing", "Default", "None"].map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>

            <div className="mt-3 text-xs font-semibold text-muted">Video Track Language</div>
            <label className="mt-2 flex items-center gap-2 text-sm text-text">
              <input
                type="checkbox"
                checked={videoLanguageEnabled}
                onChange={(event) => setVideoLanguageEnabled(event.target.checked)}
              />
              Set video track language
            </label>
            <select
              value={videoLanguage}
              disabled={!videoLanguageEnabled}
              onChange={(event) => setVideoLanguage(event.target.value)}
              className="mt-2 h-9 w-full rounded-md border border-border bg-input px-3 text-sm text-text outline-none focus:border-accent disabled:text-disabled"
            >
              {[...new Set(["und", ...presets.language])].map((language) => (
                <option key={language} value={language}>{language}</option>
              ))}
            </select>
      </>}
      files={<FileSelectionTable title="Files" files={mkvFiles} templateFile={selectionTemplate} selection={selection} warnDiffering matchingAction={!perFile} tintRows />}
      details={<>
            <div className="flex shrink-0 items-center justify-between gap-3">
              <h2 className="text-base font-semibold">Edit Tracks</h2>
            </div>
            {perFile ? (
              <div className="mt-4 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
                {selectedFiles.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center text-sm text-subtle">Select the files to edit.</div>
                ) : selectedFiles.map((file) => (
                  <FileTrackSection
                    key={file.path}
                    file={file}
                    tracks={fileTracks[file.path]}
                    onChange={(next) => setStoredFileTracks((current) => ({ ...current, [file.path]: { signature: fileSignature(file), tracks: next } }))}
                    presets={presets}
                  />
                ))}
              </div>
            ) : (
              <div className="mt-4 grid min-h-0 flex-1 auto-rows-[minmax(16.25rem,1fr)] gap-3 overflow-y-auto pr-1">
                <TrackSetEditor tracks={tracks} onChange={setTracks} presets={presets} emptyWhere="the selected template file" />
              </div>
            )}
      </>}
      summary={{
        title: "Edit Tracks Preview Summary",
        emptyText: "Build a preview to see planned property edits.",
        available: previewResult !== null,
        status: previewResult?.status ?? "",
        summary: previewResult?.summary ?? "",
        metrics: [
          { label: "Files changing", value: new Set(previewResult?.actions.map((action) => action.filePath) ?? []).size, tone: "text-success" },
          { label: "Planned edits", value: previewResult?.actions.length ?? 0, tone: "text-accent" },
          { label: "No change", value: previewResult?.noChange.length ?? 0, tone: "text-muted" },
          { label: "Skipped", value: previewResult?.skipped.length ?? 0, tone: "text-warning" }
        ],
        sections: [
          ...(differingRows.length > 0 ? [{ title: "Differs from template: tracks that receive the edits", emptyText: "", rows: differingRows }] : []),
          {
            title: "Planned changes",
            emptyText: "No property changes are needed.",
            rows: previewResult?.actions.map((action) => ({ key: `${action.filePath}-${action.index}`, title: action.fileName, detail: action.description })) ?? []
          },
          {
            title: "No change",
            emptyText: "Every selected file requires a change.",
            rows: previewResult?.noChange.map((row) => ({ key: row.filePath, title: row.fileName, detail: row.reason })) ?? []
          },
          {
            title: "Skipped",
            emptyText: "No files were skipped.",
            rows: previewResult?.skipped.map((row) => ({ key: row.filePath, title: row.fileName, detail: row.reason })) ?? []
          }
        ]
      }}
    >
      {pendingApply ? (
        <ConfirmModal
          title="Apply to files that differ from the template?"
          message={`${pendingApply.rows.length === 1 ? "1 selected file differs" : `${pendingApply.rows.length} selected files differ`} from the template. Each edit goes to the track in the same position within its type, so check that these are the tracks you mean to change.`}
          confirmLabel={`Apply to ${pendingApply.request.selectedPaths.length} file(s)`}
          onConfirm={() => { setPendingApply(null); run.applyPlan(pendingApply.request, pendingApply.plan).catch(() => { /* Mutation handlers display the error. */ }); }}
          onClose={() => setPendingApply(null)}
        >
          <div className="mt-4 overflow-hidden rounded-md border border-warning bg-input">
            {pendingApply.rows.map((row) => (
              <div key={row.key} className="border-b border-border px-4 py-3 last:border-0">
                <div className="font-semibold text-text">{row.title}</div>
                <div className="mt-1 whitespace-pre-wrap text-xs leading-5 text-muted">{row.detail}</div>
              </div>
            ))}
          </div>
        </ConfirmModal>
      ) : null}
    </OperationShell>
  );
}

function TitleModeGroup({ title, value, onChange, customValue, onCustomChange, labels }: {
  title: string;
  value: TitleMode;
  onChange: (value: TitleMode) => void;
  customValue: string;
  onCustomChange: (value: string) => void;
  labels: Record<TitleMode, string>;
}) {
  const inputId = `${title.toLowerCase().replace(/\s+/g, "-")}-mode`;
  return (
    <label className="mt-3 block" htmlFor={inputId}>
      <span className="text-xs font-semibold text-muted">{title}</span>
      <select id={inputId} value={value} onChange={(event) => onChange(event.target.value as TitleMode)} className="mt-1.5 h-9 w-full rounded-md border border-border bg-input px-3 text-sm text-text outline-none focus:border-accent">
        {(["keep", "file", "episode_title", "custom", "remove"] as TitleMode[]).map((mode) => <option key={mode} value={mode}>{labels[mode]}</option>)}
      </select>
      {value === "custom" ? (
        <input
          aria-label={`Custom ${title.toLowerCase()}`}
          value={customValue}
          onChange={(event) => onCustomChange(event.target.value)}
          placeholder={title === "Container Title" ? "Type custom container title" : "Type custom video track name"}
          className="mt-2 h-9 w-full rounded-md border border-border bg-input px-3 text-sm text-text outline-none placeholder:text-subtle focus:border-accent"
        />
      ) : null}
    </label>
  );
}

function FileTrackSection({ file, tracks, onChange, presets }: {
  file: MediaFileRow;
  tracks: TrackSet | undefined;
  onChange: (next: TrackSet) => void;
  presets: Presets;
}) {
  // Read on its own and keyed by the file's tracks, so the rows always match the file.
  const load = usePropEditTemplate(file.path, [file]);
  useEffect(() => {
    if (load.data && !tracks) onChange(trackSetFromTemplate(load.data));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load.data, tracks]);

  return (
    <details open className="rounded-lg border border-border bg-panel">
      <summary className="cursor-pointer truncate px-3 py-2 text-sm font-semibold" title={file.fileName}>{file.fileName}</summary>
      <div className="grid gap-3 px-3 pb-3">
        {tracks ? (
          <TrackSetEditor tracks={tracks} onChange={onChange} presets={presets} emptyWhere="this file" />
        ) : (
          <div className="py-6 text-center text-sm text-subtle">{load.error instanceof Error ? load.error.message : "Reading tracks..."}</div>
        )}
      </div>
    </details>
  );
}

function TrackSetEditor({ tracks, onChange, presets, emptyWhere }: {
  tracks: TrackSet;
  onChange: (next: TrackSet) => void;
  presets: Presets;
  emptyWhere: string;
}) {
  const rowsKey = (type: TrackType) => type === "audio" ? "audioTracks" : "subtitleTracks";

  function updateTrack(type: TrackType, trackNumber: number, patch: Partial<PropEditTrackConfigRow>) {
    const key = rowsKey(type);
    onChange({ ...tracks, [key]: tracks[key].map((track) => track.trackNumber === trackNumber ? { ...track, ...patch } : track) });
  }

  function setTrackCustom(type: TrackType, trackNumber: number, value: boolean) {
    const trackKey = getTrackKey(type, trackNumber);
    const others = tracks.customTrackKeys.filter((key) => key !== trackKey);
    const key = rowsKey(type);
    onChange({
      ...tracks,
      customTrackKeys: value ? [...others, trackKey] : others,
      ...(value ? { [key]: tracks[key].map((track) => track.trackNumber === trackNumber ? { ...track, nameFromMetadata: false, nameFromChannels: false, nameFromCodecChannels: false } : track) } : {})
    });
  }

  const customTrackKeys = new Set(tracks.customTrackKeys);
  return <>
    <TrackEditor
      title="Audio Tracks"
      rows={tracks.audioTracks}
      type="audio"
      defaultValue={tracks.defaultAudio}
      onDefaultChange={(defaultAudio) => onChange({ ...tracks, defaultAudio })}
      forcedValue={tracks.forcedAudio}
      onForcedChange={(forcedAudio) => onChange({ ...tracks, forcedAudio })}
      flagOptions={["Keep existing", ...tracks.audioTracks.map((track) => track.trackLabel), "None"]}
      namePresets={presets.audio}
      languagePresets={presets.language}
      customTrackKeys={customTrackKeys}
      onCustomChange={setTrackCustom}
      onChange={updateTrack}
      emptyWhere={emptyWhere}
    />
    <TrackEditor
      title="Subtitle Tracks"
      rows={tracks.subtitleTracks}
      type="subtitle"
      defaultValue={tracks.defaultSubtitle}
      onDefaultChange={(defaultSubtitle) => onChange({ ...tracks, defaultSubtitle })}
      forcedValue={tracks.forcedSubtitle}
      onForcedChange={(forcedSubtitle) => onChange({ ...tracks, forcedSubtitle })}
      flagOptions={["Keep existing", ...tracks.subtitleTracks.map((track) => track.trackLabel), "None"]}
      namePresets={presets.subtitle}
      languagePresets={presets.language}
      customTrackKeys={customTrackKeys}
      onCustomChange={setTrackCustom}
      onChange={updateTrack}
      emptyWhere={emptyWhere}
    />
  </>;
}

function FlagSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: string[] }) {
  return (
    <label className="flex items-center gap-2">
      <span className="text-sm">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)} className="h-9 w-44 rounded-md border border-border bg-input px-3 text-sm text-text outline-none focus:border-accent">
        {options.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </label>
  );
}

function TrackEditor({ title, rows, type, defaultValue, onDefaultChange, forcedValue, onForcedChange, flagOptions, namePresets, languagePresets, customTrackKeys, onCustomChange, onChange, emptyWhere }: {
  title: string;
  rows: PropEditTrackConfigRow[];
  type: TrackType;
  defaultValue: string;
  onDefaultChange: (value: string) => void;
  forcedValue: string;
  onForcedChange: (value: string) => void;
  flagOptions: string[];
  namePresets: string[];
  languagePresets: string[];
  customTrackKeys: Set<string>;
  onCustomChange: (type: TrackType, trackNumber: number, value: boolean) => void;
  onChange: (type: TrackType, trackNumber: number, patch: Partial<PropEditTrackConfigRow>) => void;
  emptyWhere: string;
}) {
  return (
    <section className="flex min-h-[16.25rem] min-w-0 flex-col rounded-lg border border-border bg-panel p-3">
      <h3 className="text-base font-semibold">{title}</h3>
      <div className="mt-2 flex shrink-0 flex-wrap gap-3">
        <FlagSelect label="Set default track" value={defaultValue} onChange={onDefaultChange} options={flagOptions} />
        <FlagSelect label="Set forced track" value={forcedValue} onChange={onForcedChange} options={flagOptions} />
      </div>

      <div className="mt-2 min-h-[8.75rem] min-w-0 flex-1 overflow-auto rounded-md border border-border bg-card">
        {rows.length === 0 ? (
          <div className="flex h-full min-h-[7.5rem] items-center justify-center px-4 text-center text-sm text-subtle">
            No embedded {type} tracks were found in {emptyWhere}.
          </div>
        ) : (
          <table className="w-full min-w-[51.25rem] table-fixed border-collapse text-left text-sm">
            <thead className="sticky top-0 bg-panel text-xs text-text">
              <tr>
                <th className="w-24 border-b border-border px-3 py-2">Track</th>
                <th className="w-20 border-b border-border px-3 py-2">Custom</th>
                <th className="w-[16.25rem] border-b border-border px-3 py-2">Name</th>
                <th className="w-32 border-b border-border px-3 py-2">Language</th>
                <th className="border-b border-border px-3 py-2">Current</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((track) => {
                const isCustom = customTrackKeys.has(getTrackKey(type, track.trackNumber));
                const nameOptions = buildTrackOptions(namePresets, track.editedName, track.currentName);
                const languageOptions = buildTrackOptions(languagePresets, track.editedLanguage, track.currentLanguage);
                const selectedName = track.nameFromCodecChannels
                  ? codecChannelTrackNameValue
                  : track.nameFromChannels
                    ? channelTrackNameValue
                    : track.nameFromMetadata
                      ? metadataTrackNameValue
                      : track.editedName;

                return (
                  <tr key={`${type}-${track.trackNumber}`} className="bg-card hover:bg-selected">
                    <td className="border-b border-border px-3 py-2 font-semibold">{track.trackLabel}</td>
                    <td className="border-b border-border px-3 py-2">
                      <input type="checkbox" aria-label={`Custom name for ${track.trackLabel}`} checked={isCustom} onChange={(event) => onCustomChange(type, track.trackNumber, event.target.checked)} />
                    </td>
                    <td className="border-b border-border px-3 py-2">
                      {isCustom ? (
                        <input
                          value={track.editedName}
                          onChange={(event) => onChange(type, track.trackNumber, { editedName: event.target.value, nameFromMetadata: false, nameFromChannels: false, nameFromCodecChannels: false })}
                          placeholder="Type custom name"
                          className="h-8 w-full rounded-md border border-border bg-input px-3 text-sm text-text outline-none placeholder:text-subtle focus:border-accent"
                        />
                      ) : (
                        <select
                          value={selectedName}
                          onChange={(event) => onChange(
                            type,
                            track.trackNumber,
                            event.target.value === codecChannelTrackNameValue
                              ? { nameFromCodecChannels: true, nameFromChannels: false, nameFromMetadata: false }
                              : event.target.value === channelTrackNameValue
                              ? { nameFromChannels: true, nameFromMetadata: false, nameFromCodecChannels: false }
                              : event.target.value === metadataTrackNameValue
                                ? { nameFromMetadata: true, nameFromChannels: false, nameFromCodecChannels: false }
                                : { editedName: event.target.value, nameFromMetadata: false, nameFromChannels: false, nameFromCodecChannels: false }
                          )}
                          className="h-8 w-full rounded-md border border-border bg-input px-3 text-sm text-text outline-none focus:border-accent"
                        >
                          {type === "audio" && <option value={metadataTrackNameValue}>Auto Sort: [codec] [language] [channel]</option>}
                          {type === "audio" && <option value={codecChannelTrackNameValue}>Auto Sort: [codec] [channel]</option>}
                          {type === "audio" && <option value={channelTrackNameValue}>Auto Sort: [channel]</option>}
                          {nameOptions.map((option) => <option key={option} value={option}>{option}</option>)}
                        </select>
                      )}
                    </td>
                    <td className="border-b border-border px-3 py-2">
                      <select
                        value={track.editedLanguage}
                        onChange={(event) => onChange(type, track.trackNumber, { editedLanguage: event.target.value })}
                        className="h-8 w-full rounded-md border border-border bg-input px-3 text-sm text-text outline-none focus:border-accent"
                      >
                        {languageOptions.map((option) => <option key={option} value={option}>{option}</option>)}
                      </select>
                    </td>
                    <td className="truncate border-b border-border px-3 py-2 text-muted" title={buildCurrentTrackSummary(track)}>
                      {buildCurrentTrackSummary(track)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function getTrackKey(type: TrackType, trackNumber: number) {
  return `${type}:${trackNumber}`;
}

function buildTrackOptions(configuredValues: string[], ...priorityValues: string[]) {
  const seen = new Set<string>();
  const values = [...priorityValues, ...configuredValues]
    .map((value) => value.trim())
    .filter((value) => {
      if (!value || seen.has(value.toLowerCase())) return false;
      seen.add(value.toLowerCase());
      return true;
    });
  const hasBlank = [...priorityValues, ...configuredValues].some((value) => !value.trim());
  return hasBlank ? ["", ...values] : values;
}

function buildCurrentTrackSummary(track: PropEditTrackConfigRow) {
  const parts = [
    track.currentLanguage || "und",
    track.currentName || "No name"
  ];
  if (track.currentDefault) parts.push("default");
  return parts.join(" | ");
}

function buildMetadataTrackName(track: PropEditTrackConfigRow) {
  const language = languageDisplayName(track.editedLanguage || track.currentLanguage || "und");
  const codec = codecDisplayName(track.currentCodec);
  return [
    codec,
    language,
    track.currentChannels == null ? "" : channelDisplayName(track.currentChannels)
  ].filter(Boolean).join(" ");
}

function channelDisplayName(channels: number) {
  if (channels === 1) return "1.0";
  if (channels === 2) return "2.0";
  if (channels === 6) return "5.1";
  if (channels === 8) return "7.1";
  return `${channels}.0`;
}

function descriptiveChannelName(channels: number) {
  if (channels === 1) return "1.0 Mono";
  if (channels === 2) return "2.0 Stereo";
  if (channels === 6) return "5.1 Surround";
  if (channels === 8) return "7.1 Surround";
  return channelDisplayName(channels);
}

function codecDisplayName(codec: string) {
  const normalized = codec.trim().toLowerCase();
  if (normalized === "aac") return "AAC";
  if (normalized === "ac-3" || normalized === "ac3") return "AC-3";
  if (normalized === "e-ac-3" || normalized === "eac3") return "E-AC-3";
  if (normalized === "dts") return "DTS";
  if (normalized === "truehd") return "TrueHD";
  if (normalized === "opus") return "Opus";
  if (normalized === "flac") return "FLAC";
  return codec.trim();
}

function languageDisplayName(language: string) {
  const normalized = language.trim().toLowerCase();
  const names: Record<string, string> = {
    eng: "English", en: "English", jpn: "Japanese", ja: "Japanese",
    spa: "Spanish", es: "Spanish", fra: "French", fre: "French", fr: "French",
    deu: "German", ger: "German", de: "German", ita: "Italian", it: "Italian",
    por: "Portuguese", pt: "Portuguese", kor: "Korean", ko: "Korean",
    zho: "Chinese", chi: "Chinese", zh: "Chinese", rus: "Russian", ru: "Russian",
    ara: "Arabic", ar: "Arabic", hin: "Hindi", hi: "Hindi", nld: "Dutch",
    dut: "Dutch", nl: "Dutch", pol: "Polish", pl: "Polish", tur: "Turkish",
    tr: "Turkish", und: "Undetermined"
  };
  return names[normalized] ?? language.trim();
}
