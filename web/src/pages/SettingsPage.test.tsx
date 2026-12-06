import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";

import { SettingsPage } from "./SettingsPage";
import { renderWithBackend } from "../test/render";
import type { WebMediaServer, WebSettings } from "../generated/contracts";

function settings(overrides: Partial<WebSettings> = {}): WebSettings {
  return {
    hasTvdbApiKey: false,
    hasTvdbPin: false,
    hasTmdbApiKey: false,
    hasAnidbClient: false,
    tvdbLanguage: "eng",
    renameLookupProvider: "TVDB",
    renameTemplate: "{series}",
    renameTemplates: [],
    audioNamePresets: [],
    subtitleNamePresets: [],
    languagePresets: [],
    mkvMergeDefaultAudioLanguages: "eng",
    mkvMergeDefaultSubtitleLanguages: "eng",
    mkvToolNixDirectory: null,
    ffmpegDirectory: null,
    defaultRoot: null,
    defaultRootName: "Home",
    libraryRoots: [],
    ignoredScanFolderNames: [],
    ignoredScanFileSuffixes: [],
    useQuickHashOnUnreliableTimestamps: false,
    renamePreviewCompactView: false,
    maxScanWorkers: 4,
    maxEditWorkers: 2,
    maxRemuxWorkers: 1,
    watchFolders: [],
    enableLiveWatchFolderMonitoring: false,
    watchDebounceMillis: 750,
    watchReconciliationIntervalMinutes: 30,
    watchForcePolling: false,
    selectedThemeName: "Dark",
    customThemes: [],
    mediaServers: [],
    mediaServerPathMappings: [],
    subtitleFonts: [],
    ...overrides
  };
}

const status = {
  name: "MKV Orchestrator",
  version: "0.1.0",
  mediaRoot: "/media",
  configRoot: "/config",
  sourceRoots: [],
  tools: [],
  contractVersion: 1
};

async function openRenameTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /^rename$/i }));
}

function SettingsLocation() {
  return <output data-testid="settings-location">{useLocation().search}</output>;
}

async function openProvidersTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /^api providers$/i }));
}

describe("Settings providers", () => {
  it("preserves tab selection in the URL and keeps tabs outside the active card", async () => {
    const user = userEvent.setup();
    renderWithBackend(<><SettingsPage /><SettingsLocation /></>, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings())
    });
    await user.click(await screen.findByRole("button", { name: "Appearance" }));
    expect(screen.getByTestId("settings-location")).toHaveTextContent("?tab=appearance");
    expect(screen.getByRole("navigation", { name: "Settings sections" }).closest("section")).toBeNull();
    expect(screen.getByRole("region", { name: "Appearance" })).toContainElement(screen.getByRole("heading", { name: "Custom Theme" }));
    expect(screen.queryByRole("button", { name: "Save Settings" })).not.toBeInTheDocument();
  });

  it("places API Providers directly after General and keeps providers out of Rename", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings())
    });

    const tabs = await screen.findAllByRole("button");
    const generalIndex = tabs.findIndex((button) => button.textContent === "General");
    const providersIndex = tabs.findIndex((button) => button.textContent === "API Providers");
    expect(providersIndex).toBe(generalIndex + 1);
    const settingsNavigation = screen.getByRole("navigation", { name: "Settings sections" });
    expect(settingsNavigation.closest("section")).toBeNull();
    expect(settingsNavigation).toContainElement(screen.getByRole("button", { name: "General" }));

    await openProvidersTab(user);
    for (const heading of ["TVDB", "TMDB", "AniDB", "Provider Defaults"]) {
      expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    }
    await openRenameTab(user);
    expect(screen.queryByRole("heading", { name: "API Providers" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Rename Templates" })).toBeInTheDocument();
  });

  /// The backend supports four providers. Anything missing from this list is
  /// unreachable however well the Rust side works.
  it("offers every provider the backend implements", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings())
    });
    await openProvidersTab(user);

    for (const provider of ["TVDB", "TMDB", "AniDB", "AniList"]) {
      expect(await screen.findByRole("option", { name: provider })).toBeInTheDocument();
    }
  });

  /// AniDB uses a registered client name, not an API key, so it needs its own
  /// field; without one the provider can search but never load episodes.
  it("exposes the AniDB client field and saves it", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(settings({ hasAnidbClient: true }));

    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings()),
      saveWebSettings
    });

    await openProvidersTab(user);
    const field = await screen.findByLabelText(/anidb client/i);
    await user.type(field, "mkvo/1");

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled());
    expect(saveWebSettings.mock.calls[0][0].anidbClient).toBe("mkvo/1");
  });

  /// A saved secret is never returned, only a `has*` flag, so the field shows
  /// masking dots while keeping its real value empty and preserving the key.
  it("does not resend a stored secret that was left untouched", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(settings({ hasTvdbApiKey: true }));

    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ hasTvdbApiKey: true })),
      saveWebSettings
    });

    await openProvidersTab(user);
    const field = await screen.findByLabelText(/tvdb api key/i);
    expect(field).toHaveAttribute("placeholder", "••••••••••••");
    expect(field).toHaveValue("");

    fireEvent.change(screen.getByLabelText("Metadata Language"), { target: { value: "jpn" } });
    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled());
    expect(saveWebSettings.mock.calls[0][0].tvdbApiKey).toBeUndefined();
  });

  it("tests TVDB and TMDB directly and omits saved-secret removal checkboxes", async () => {
    const user = userEvent.setup();
    const testRenameProvider = vi.fn()
      .mockResolvedValueOnce({ status: "TVDB connection successful." })
      .mockResolvedValueOnce({ status: "TMDB connection successful." });
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({
        hasTvdbApiKey: true,
        hasTvdbPin: true,
        hasTmdbApiKey: true,
        hasAnidbClient: true
      })),
      testRenameProvider
    });
    await openProvidersTab(user);

    expect(screen.queryByText(/remove saved/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Test TVDB" }));
    await waitFor(() => expect(testRenameProvider).toHaveBeenLastCalledWith({ provider: "TVDB", language: "eng" }));
    await user.click(screen.getByRole("button", { name: "Test TMDB" }));
    await waitFor(() => expect(testRenameProvider).toHaveBeenLastCalledWith({ provider: "TMDB", language: "eng" }));
    expect(testRenameProvider).toHaveBeenCalledTimes(2);
  });
});

describe("Settings library folders", () => {
  it("stacks Appearance cards in theme customization order", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings())
    });
    await user.click(await screen.findByRole("button", { name: /^appearance$/i }));
    expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent))
      .toEqual(["Appearance", "Theme", "Custom Theme", "Theme JSON"]);
    const customTheme = screen.getByRole("heading", { name: "Custom Theme" }).closest("section")!;
    expect(customTheme).toContainElement(screen.getByRole("combobox", { name: "Theme color label" }));
    expect(customTheme).toContainElement(screen.getByRole("button", { name: "Save Custom Theme" }));
  });

  it("opens and dismisses the compact Add Server form on demand", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings())
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));
    expect(screen.queryByRole("heading", { name: "Add a server" })).not.toBeInTheDocument();
    const addButton = screen.getByRole("button", { name: "Add server" });
    expect(addButton).toHaveAttribute("aria-expanded", "false");
    await user.click(addButton);
    expect(screen.getByRole("heading", { name: "Add a server" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("heading", { name: "Add a server" })).not.toBeInTheDocument();
  });

  it("uses the mounted server media path as an editable Home directory", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(
      settings({ defaultRoot: "/media/tv" })
    );

    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve({ ...status, mediaRoot: "/media" }),
      getWebSettings: () => Promise.resolve(settings()),
      saveWebSettings
    });

    await user.click(await screen.findByRole("button", { name: /^general$/i }));
    expect(await screen.findByRole("heading", { name: "Default Directory" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /server storage/i })).not.toBeInTheDocument();
    expect(await screen.findByRole("textbox", { name: /default directory name/i })).toHaveValue("Home");
    const directory = await screen.findByRole("textbox", { name: /^default directory$/i });
    expect(directory).toHaveValue("/media");
    expect(screen.queryByText(/paths are resolved inside/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Config Root")).not.toBeInTheDocument();

    await user.clear(directory);
    await user.type(directory, "/media/tv");

    await waitFor(() => {
      expect(saveWebSettings.mock.calls.at(-1)?.[0].defaultRoot).toBe("/media/tv");
      expect(saveWebSettings.mock.calls.at(-1)?.[0].defaultRootName).toBe("Home");
    }, { timeout: 2500 });
  });

  it("automatically saves a changed desktop default directory", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(
      settings({ defaultRoot: "D:\\Media" })
    );

    renderWithBackend(<SettingsPage />, {
      transport: "tauri",
      getStatus: () => Promise.resolve({ ...status, mediaRoot: "" }),
      getWebSettings: () => Promise.resolve(settings()),
      saveWebSettings
    });

    await user.click(await screen.findByRole("button", { name: /^general$/i }));
    const homeName = await screen.findByRole("textbox", { name: /default directory name/i });
    await user.clear(homeName);
    await user.type(homeName, "Downloads");
    await user.type(await screen.findByRole("textbox", { name: /^default directory$/i }), "D:\\Media");

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled(), { timeout: 2500 });
    expect(saveWebSettings.mock.calls.at(-1)?.[0].defaultRoot).toBe("D:\\Media");
    expect(saveWebSettings.mock.calls.at(-1)?.[0].defaultRootName).toBe("Downloads");
    expect(saveWebSettings.mock.calls.at(-1)?.[0].libraryRoots).toEqual([]);
    const savedNotification = await screen.findByText("Settings saved automatically.");
    expect(savedNotification.closest('[role="status"]')).toHaveClass("fixed", "bottom-4", "right-4");
    expect(screen.getByRole("navigation", { name: "Settings sections" })).not.toContainElement(savedNotification);
    await user.click(screen.getByRole("button", { name: "Dismiss settings notification" }));
    expect(screen.queryByText("Settings saved automatically.")).not.toBeInTheDocument();
  });

  it("saves the desktop default directory separately from Quick Access", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(
      settings({ defaultRoot: "D:\\Media" })
    );

    renderWithBackend(<SettingsPage />, {
      transport: "tauri",
      getStatus: () => Promise.resolve({ ...status, mediaRoot: "" }),
      getWebSettings: () => Promise.resolve(settings()),
      saveWebSettings
    });

    await user.click(await screen.findByRole("button", { name: /^general$/i }));
    const directory = await screen.findByRole("textbox", { name: /^default directory$/i });
    await user.type(directory, "D:\\Media");

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled());
    expect(saveWebSettings.mock.calls[0][0].defaultRoot).toBe("D:\\Media");
    expect(saveWebSettings.mock.calls[0][0].libraryRoots).toEqual([]);
  });

  /// The container case the setting exists for: one bind mount, several shares
  /// inside it, each wanted as its own entry in the browser.
  it("saves several folders from inside a single mount", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(
      settings({
        libraryRoots: [
          { name: "Anime", path: "/mnt/user/anime" },
          { name: "TV", path: "/mnt/user/tv" }
        ]
      })
    );

    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve({ ...status, mediaRoot: "/mnt/user" }),
      getWebSettings: () => Promise.resolve(settings()),
      saveWebSettings
    });

    await user.click(await screen.findByRole("button", { name: /^general$/i }));
    await user.click(await screen.findByRole("button", { name: /add folder/i }));
    await user.type(screen.getByLabelText(/quick access folder 1 name/i), "Anime");
    await user.type(screen.getByLabelText(/quick access folder 1 path/i), "/mnt/user/anime");
    await user.click(screen.getByRole("button", { name: /add folder/i }));
    await user.type(screen.getByLabelText(/quick access folder 2 name/i), "TV");
    await user.type(screen.getByLabelText(/quick access folder 2 path/i), "/mnt/user/tv");

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled());
    expect(saveWebSettings.mock.calls[0][0].libraryRoots).toEqual([
      { name: "Anime", path: "/mnt/user/anime" },
      { name: "TV", path: "/mnt/user/tv" }
    ]);
  });

  it("loads folders already configured and can remove one", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(settings());

    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () =>
        Promise.resolve(
          settings({
            defaultRoot: "/mnt/user",
            libraryRoots: [
              { name: "Anime", path: "/mnt/user/anime" },
              { name: "TV", path: "/mnt/user/tv" }
            ]
          })
        ),
      saveWebSettings
    });

    await user.click(await screen.findByRole("button", { name: /^general$/i }));
    await waitFor(() =>
      expect(screen.getByLabelText(/quick access folder 1 name/i)).toHaveValue("Anime")
    );

    await user.click(screen.getByRole("button", { name: /remove quick access folder 1/i }));

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled());
    expect(saveWebSettings.mock.calls[0][0].libraryRoots).toEqual([
      { name: "TV", path: "/mnt/user/tv" }
    ]);
  });

  /// With index keys, removing the first row handed its inputs to the second
  /// row, so focus and a half-typed value jumped to the wrong folder.
  it("keeps each Quick Access row's own inputs when another is removed", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({
        defaultRoot: "/media",
        libraryRoots: [
          { name: "Anime", path: "/media/anime" },
          { name: "TV", path: "/media/tv" }
        ]
      })),
      saveWebSettings: vi.fn().mockResolvedValue(settings())
    });

    await user.click(await screen.findByRole("button", { name: /^general$/i }));
    const tvName = await screen.findByDisplayValue("TV");
    await user.click(screen.getByRole("button", { name: /remove quick access folder 1/i }));

    expect(tvName).toBeInTheDocument();
    expect(tvName).toHaveValue("TV");
  });

  it("reorders Quick Access folders and automatically saves their order", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(settings());

    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({
        defaultRoot: "/media",
        libraryRoots: [
          { name: "Anime", path: "/media/anime" },
          { name: "TV", path: "/media/tv" },
          { name: "Movies", path: "/media/movies" }
        ]
      })),
      saveWebSettings
    });

    await user.click(await screen.findByRole("button", { name: /^general$/i }));
    await user.click(await screen.findByRole("button", { name: /move quick access folder 2 up/i }));

    expect(screen.getByLabelText(/quick access folder 1 name/i)).toHaveValue("TV");
    expect(screen.getByLabelText(/quick access folder 2 name/i)).toHaveValue("Anime");
    await waitFor(() => {
      expect(saveWebSettings.mock.calls.at(-1)?.[0].libraryRoots).toEqual([
        { name: "TV", path: "/media/tv" },
        { name: "Anime", path: "/media/anime" },
        { name: "Movies", path: "/media/movies" }
      ]);
    }, { timeout: 2500 });
  });

  it("promotes the first legacy shortcut to Home without saving until edited", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(
      settings({
        defaultRoot: "/mnt/user/anime",
        libraryRoots: [{ name: "TV", path: "/mnt/user/tv" }]
      })
    );

    renderWithBackend(<SettingsPage />, {
      transport: "tauri",
      getStatus: () => Promise.resolve({ ...status, mediaRoot: "/mnt/user/anime" }),
      getWebSettings: () => Promise.resolve(settings({
        libraryRoots: [
          { name: "Anime", path: "/mnt/user/anime" },
          { name: "TV", path: "/mnt/user/tv" }
        ]
      })),
      saveWebSettings
    });

    await user.click(await screen.findByRole("button", { name: "General" }));
    expect(await screen.findByLabelText("Default Directory")).toHaveValue("/mnt/user/anime");
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(saveWebSettings).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Dismiss settings notification" })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Default Directory Name"), " updated");
    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled(), { timeout: 2500 });
    const request = saveWebSettings.mock.calls.at(-1)?.[0];
    expect(request.defaultRoot).toBe("/mnt/user/anime");
    expect(request.libraryRoots).toEqual([{ name: "TV", path: "/mnt/user/tv" }]);
  });

  /// A half-finished row must not be saved as an unnamed root.
  it("drops a row that was never filled in", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(settings());

    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings()),
      saveWebSettings
    });

    await user.click(await screen.findByRole("button", { name: /^general$/i }));
    await user.click(await screen.findByRole("button", { name: /add folder/i }));
    await user.type(screen.getByLabelText("Default Directory Name"), " updated");

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled());
    expect(saveWebSettings.mock.calls[0][0].libraryRoots).toEqual([]);
  });

  /// Typing a path by hand is fine, but browsing is the point on the desktop.
  it("fills a row from the browser and names it after the folder", async () => {
    const user = userEvent.setup();

    renderWithBackend(<SettingsPage />, {
      transport: "tauri",
      getStatus: () => Promise.resolve({ ...status, mediaRoot: "" }),
      getWebSettings: () => Promise.resolve(settings()),
      browseFileSystem: (path?: string) =>
        Promise.resolve(
          path
            ? { path, parentPath: "", entries: [] }
            : { path: "", parentPath: null, entries: [{ name: "D:", path: "D:\\", kind: "folder" as const, sizeBytes: null, modifiedUtc: "1970-01-01T00:00:00Z" }] }
        )
    });

    await user.click(await screen.findByRole("button", { name: /^general$/i }));
    await user.click(await screen.findByRole("button", { name: /add folder/i }));
    await user.click(screen.getByRole("button", { name: /browse for quick access folder 1/i }));

    // "D:" is both a sidebar shortcut and a row; the row is the one to open.
    const rows = await screen.findAllByText("D:");
    const cell = rows.find((element) => element.closest("tr"));
    await user.dblClick(cell!);
    await user.click(await screen.findByRole("button", { name: /select this folder/i }));

    await waitFor(() =>
      expect(screen.getByLabelText(/quick access folder 1 path/i)).toHaveValue("D:\\")
    );
  });
});

describe("Settings defaults", () => {
  it("resets rename templates and automatically saves them", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(settings({
      renameTemplate: "{series} - S{season:00}E{episode:00} - {episodeTitle}",
      renameTemplates: ["{title}", "{title} ({year})", "{series} - S{season:00}E{episode:00} - {episodeTitle}", "S{season:00}E{episode:00} - {episodeTitle}", "{series} - {absolute:000} - {episodeTitle}"]
    }));

    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ renameTemplate: "custom", renameTemplates: ["custom"] })),
      saveWebSettings
    });

    await openRenameTab(user);
    await user.click(await screen.findByRole("button", { name: /reset to defaults/i }));

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled(), { timeout: 2500 });
    expect(saveWebSettings.mock.calls.at(-1)?.[0].renameTemplates).toHaveLength(5);
    expect(saveWebSettings.mock.calls.at(-1)?.[0].renameTemplate).toContain("{episodeTitle}");
  });

  it("resets every preset list and mux default", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(settings());

    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({
        audioNamePresets: ["Custom"],
        subtitleNamePresets: ["Custom"],
        languagePresets: ["zzz"],
        mkvMergeDefaultAudioLanguages: "zzz",
        mkvMergeDefaultSubtitleLanguages: "zzz"
      })),
      saveWebSettings
    });

    await user.click(await screen.findByRole("button", { name: /^presets$/i }));
    await user.click(await screen.findByRole("button", { name: /reset all presets/i }));

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled(), { timeout: 2500 });
    const request = saveWebSettings.mock.calls.at(-1)?.[0];
    expect(request.audioNamePresets).toEqual(["English", "Japanese", "Commentary"]);
    expect(request.subtitleNamePresets).toEqual([
      "Dialogue",
      "English",
      "English Forced",
      "English SDH",
      "Signs & Songs",
      "Fansub",
    ]);
    expect(request.languagePresets).toEqual(["eng", "jpn", "kor", "und"]);
    expect(request.ignoredScanFolderNames).toEqual([
      "Backdrops", "Extras", "Featurettes", "OVAs", "Sample", "Samples", "Specials", "Trailer", "Trailers"
    ]);
    expect(request.ignoredScanFileSuffixes).toEqual([
      "-trailer", "-sample", "-featurette", "-extra", "-behindthescenes", "-deleted", "-interview"
    ]);
    expect(request.mkvMergeDefaultAudioLanguages).toBe("eng,jpn");
    expect(request.mkvMergeDefaultSubtitleLanguages).toBe("eng");
  });
});

describe("Settings media tools", () => {
  it("loads and saves desktop tool directories", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockImplementation((request) => Promise.resolve(settings({
      mkvToolNixDirectory: request.mkvToolNixDirectory ?? null,
      ffmpegDirectory: request.ffmpegDirectory ?? null
    })));

    renderWithBackend(<SettingsPage />, {
      transport: "tauri",
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({
        mkvToolNixDirectory: "C:\\Tools\\MKVToolNix",
        ffmpegDirectory: "C:\\Tools\\FFmpeg\\bin"
      })),
      saveWebSettings
    });

    await user.click(await screen.findByRole("button", { name: /^general$/i }));
    const ffmpeg = await screen.findByLabelText(/^ffmpeg directory$/i);
    expect(ffmpeg).toHaveValue("C:\\Tools\\FFmpeg\\bin");
    await user.clear(ffmpeg);
    await user.type(ffmpeg, "D:\\Portable\\ffmpeg\\bin");

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled(), { timeout: 2500 });
    const request = saveWebSettings.mock.calls.at(-1)?.[0];
    expect(request.mkvToolNixDirectory).toBe("C:\\Tools\\MKVToolNix");
    expect(request.ffmpegDirectory).toBe("D:\\Portable\\ffmpeg\\bin");
  });
});

describe("Settings appearance", () => {
  it("lets users select and preview any theme color label", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings())
    });

    await user.click(await screen.findByRole("button", { name: /^appearance$/i }));
    const colorLabel = await screen.findByRole("combobox", { name: /theme color label/i });
    expect(colorLabel.querySelector('[aria-hidden="true"]')).toHaveStyle({ backgroundColor: "#BD93F9" });
    await user.click(colorLabel);
    const borderOption = screen.getByRole("option", { name: /^Border /i });
    expect(borderOption.querySelector('[aria-hidden="true"]')).toHaveStyle({ backgroundColor: "#3B4252" });
    await user.click(borderOption);
    const colorInput = await screen.findByLabelText(/^border color$/i);
    expect(colorInput).toHaveClass("theme-color-input");
    fireEvent.change(colorInput, { target: { value: "#12ab34" } });

    expect(document.documentElement.style.getPropertyValue("--color-border")).toBe("#12AB34");
    expect((screen.getByLabelText(/theme json/i) as HTMLTextAreaElement).value).toContain('"Border": "#12AB34"');
  });
});

function mediaServer(overrides: Partial<WebMediaServer> = {}): WebMediaServer {
  return {
    id: "0198c1d2-0000-7000-8000-000000000001",
    name: "Home",
    type: "jellyfin",
    serverUrl: "http://jellyfin.local:8096",
    hasApiKey: true,
    isDefault: true,
    lastSyncedUtc: null,
    libraries: [],
    ...overrides
  };
}

describe("Settings media servers", () => {
  /// A saved key is never returned, so the field reloads blank. Sending that
  /// blank string made the backend test with no credential at all.
  it("tests a saved server without sending a blank key", async () => {
    const user = userEvent.setup();
    const testMediaServerConnection = vi.fn().mockResolvedValue({ success: true, status: "Connection succeeded.", libraryCount: 0 });
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ mediaServers: [mediaServer()] })),
      testMediaServerConnection
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));
    await user.click(screen.getByRole("button", { name: "Edit Home" }));
    await user.click(screen.getByRole("button", { name: "Test Home" }));

    await waitFor(() => expect(testMediaServerConnection).toHaveBeenCalled());
    const request = testMediaServerConnection.mock.calls[0][0];
    expect(request.id).toBe(mediaServer().id);
    expect(request.apiKey).toBeUndefined();
  });

  it("tests with a key that was just typed", async () => {
    const user = userEvent.setup();
    const testMediaServerConnection = vi.fn().mockResolvedValue({ success: true, status: "Connection succeeded.", libraryCount: 0 });
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ mediaServers: [mediaServer()] })),
      saveWebSettings: vi.fn().mockResolvedValue(settings({ mediaServers: [mediaServer()] })),
      testMediaServerConnection
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));
    await user.click(screen.getByRole("button", { name: "Edit Home" }));
    fireEvent.change(screen.getByLabelText("API key / token"), { target: { value: "new-key" } });
    await user.click(screen.getByRole("button", { name: "Test Home" }));

    await waitFor(() => expect(testMediaServerConnection).toHaveBeenCalled());
    expect(testMediaServerConnection.mock.calls[0][0].apiKey).toBe("new-key");
  });

  /// The backend reports the type in lower case. With capitalised option
  /// values nothing matched and the browser showed the first option, Emby.
  it("shows the saved server type instead of the first option", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ mediaServers: [mediaServer()] }))
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));
    await user.click(screen.getByRole("button", { name: "Edit Home" }));

    expect(screen.getByLabelText("Type")).toHaveDisplayValue("Jellyfin");
  });

  it("makes the first remaining server the default when the default is deleted", async () => {
    const user = userEvent.setup();
    const other = mediaServer({ id: "0198c1d2-0000-7000-8000-000000000002", name: "Attic", isDefault: false });
    const saveWebSettings = vi.fn().mockResolvedValue(settings({ mediaServers: [{ ...other, isDefault: true }] }));
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ mediaServers: [mediaServer(), other] })),
      saveWebSettings
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));
    await user.click(screen.getByRole("button", { name: "Delete Home" }));

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalled());
    expect(saveWebSettings.mock.calls[0][0].mediaServers).toEqual([
      expect.objectContaining({ id: other.id, isDefault: true })
    ]);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe("Settings autosave", () => {
  /// The response to a save used to be poured back into every field, so
  /// whatever was typed while it was in flight disappeared.
  it("keeps what was typed while a save was in flight", async () => {
    const user = userEvent.setup();
    const first = deferred<WebSettings>();
    const saveWebSettings = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementation((request) => Promise.resolve(settings({ tvdbLanguage: request.tvdbLanguage })));
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings()),
      saveWebSettings
    });
    await openProvidersTab(user);
    const language = screen.getByLabelText("Metadata Language");

    fireEvent.change(language, { target: { value: "jpn" } });
    await waitFor(() => expect(saveWebSettings).toHaveBeenCalledTimes(1), { timeout: 2500 });
    fireEvent.change(language, { target: { value: "kor" } });
    first.resolve(settings({ tvdbLanguage: "jpn" }));

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalledTimes(2), { timeout: 2500 });
    expect(language).toHaveValue("kor");
    expect(saveWebSettings.mock.calls[1][0].tvdbLanguage).toBe("kor");
  });

  it("never has two saves in flight", async () => {
    const user = userEvent.setup();
    const first = deferred<WebSettings>();
    const saveWebSettings = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue(settings());
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings()),
      saveWebSettings
    });
    await openProvidersTab(user);
    const language = screen.getByLabelText("Metadata Language");

    fireEvent.change(language, { target: { value: "jpn" } });
    await waitFor(() => expect(saveWebSettings).toHaveBeenCalledTimes(1), { timeout: 2500 });
    fireEvent.change(language, { target: { value: "kor" } });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(saveWebSettings).toHaveBeenCalledTimes(1);

    first.resolve(settings({ tvdbLanguage: "jpn" }));
    await waitFor(() => expect(saveWebSettings).toHaveBeenCalledTimes(2));
    expect(saveWebSettings.mock.calls[1][0].tvdbLanguage).toBe("kor");
  });
});

describe("Settings rendering", () => {
  /// The custom themes were read and parsed from localStorage on every render,
  /// that is on every keystroke in any field.
  it("does not read localStorage while typing", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings()),
      saveWebSettings: vi.fn().mockResolvedValue(settings())
    });
    await user.click(await screen.findByRole("button", { name: /^appearance$/i }));
    const name = await screen.findByLabelText("Custom Theme Name");
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    try {
      await user.type(name, " two");
      expect(getItem).not.toHaveBeenCalled();
    } finally {
      getItem.mockRestore();
    }
  });
});

describe("Settings media server saves", () => {
  /// secrets.json is plain JSON with owner-only permissions; it is not encrypted.
  it("says truthfully how keys are stored", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings())
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));

    expect(screen.getByText(/stored unencrypted in secrets\.json/i)).toBeInTheDocument();
    expect(screen.queryByText(/encrypted before/i)).not.toBeInTheDocument();
  });

  /// A typed key used to stay in the form and ride along with every later
  /// save, so changing the URL afterwards stored it for the new URL too.
  it("clears a key from its field once it is stored, so a new URL does not get it", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockImplementation((request) => Promise.resolve(settings({
      mediaServers: [mediaServer({ serverUrl: request.mediaServers[0].serverUrl, hasApiKey: true })]
    })));
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ mediaServers: [mediaServer({ hasApiKey: false })] })),
      saveWebSettings
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));
    await user.click(screen.getByRole("button", { name: "Edit Home" }));
    const key = screen.getByLabelText("API key / token");

    fireEvent.change(key, { target: { value: "new-key" } });
    await waitFor(() => expect(key).toHaveValue(""), { timeout: 2500 });
    expect(key).toHaveAttribute("placeholder", "••••••••••••");
    expect(saveWebSettings.mock.calls[0][0].mediaServers[0].apiKey).toBe("new-key");

    const url = screen.getByLabelText("Server URL");
    fireEvent.focus(url);
    fireEvent.change(url, { target: { value: "http://other.local:8096" } });
    fireEvent.blur(url);
    await waitFor(() => expect(saveWebSettings.mock.calls.at(-1)?.[0].mediaServers[0].serverUrl).toBe("http://other.local:8096"), { timeout: 2500 });
    expect(saveWebSettings.mock.calls.at(-1)?.[0].mediaServers[0].apiKey).toBeUndefined();
  });

  it("has Dashboard check a media server again once a new key is saved", async () => {
    const user = userEvent.setup();
    const check = vi.fn(() => Promise.resolve("rejected"));
    function DashboardCheck() {
      useQuery({ queryKey: ["media-server-check", "server-1"], queryFn: check, staleTime: Number.POSITIVE_INFINITY });
      return null;
    }
    renderWithBackend(<><SettingsPage /><DashboardCheck /></>, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ mediaServers: [mediaServer({ hasApiKey: true })] })),
      saveWebSettings: (request) => Promise.resolve(settings({ mediaServers: [mediaServer({ hasApiKey: true })], maxScanWorkers: request.maxScanWorkers ?? 4 }))
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));
    await user.click(screen.getByRole("button", { name: "Edit Home" }));
    expect(check).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("API key / token"), { target: { value: "new-key" } });
    await waitFor(() => expect(check).toHaveBeenCalledTimes(2), { timeout: 2500 });
  });

  it("keeps a key that was edited while its save was in flight", async () => {
    const user = userEvent.setup();
    const first = deferred<WebSettings>();
    const saveWebSettings = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValue(settings({ mediaServers: [mediaServer()] }));
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ mediaServers: [mediaServer({ hasApiKey: false })] })),
      saveWebSettings
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));
    await user.click(screen.getByRole("button", { name: "Edit Home" }));
    const key = screen.getByLabelText("API key / token");

    fireEvent.change(key, { target: { value: "new" } });
    await waitFor(() => expect(saveWebSettings).toHaveBeenCalledTimes(1), { timeout: 2500 });
    fireEvent.change(key, { target: { value: "new-key" } });
    first.resolve(settings({ mediaServers: [mediaServer()] }));

    await waitFor(() => expect(saveWebSettings).toHaveBeenCalledTimes(2), { timeout: 2500 });
    expect(saveWebSettings.mock.calls[1][0].mediaServers[0].apiKey).toBe("new-key");
  });

  it("clears a provider key from its field once it is stored", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings()),
      saveWebSettings: vi.fn().mockResolvedValue(settings({ hasTvdbApiKey: true }))
    });
    await openProvidersTab(user);
    const key = screen.getByLabelText("TVDB API Key");

    fireEvent.change(key, { target: { value: "tvdb-key" } });

    await waitFor(() => expect(key).toHaveValue(""), { timeout: 2500 });
    expect(key).toHaveAttribute("placeholder", "••••••••••••");
  });

  /// The backend drops a stored key when the URL changes, so the form says so
  /// before and after the save instead of leaving masking dots behind.
  it("warns that a new URL needs the key again", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockResolvedValue(settings({
      mediaServers: [mediaServer({ serverUrl: "http://other.local:8096", hasApiKey: false })]
    }));
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ mediaServers: [mediaServer()] })),
      saveWebSettings
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));
    await user.click(screen.getByRole("button", { name: "Edit Home" }));

    fireEvent.change(screen.getByLabelText("Server URL"), { target: { value: "http://other.local:8096" } });
    expect(screen.getByText(/a new url needs the api key again/i)).toBeInTheDocument();

    expect(await screen.findByText(/enter the api key for home again/i, undefined, { timeout: 2500 })).toBeInTheDocument();
    expect(screen.getByLabelText("API key / token")).toHaveAttribute("placeholder", "API key or token");
  });

  /// Editing 192.168.1.10 passes through 192.168.1.1, a valid URL. Saved after a
  /// pause, it made the backend delete the key for good.
  it("holds back a URL change until the field is left", async () => {
    const user = userEvent.setup();
    const saveWebSettings = vi.fn().mockImplementation((request) => Promise.resolve(settings({
      watchFolders: request.watchFolders,
      mediaServers: [mediaServer({ serverUrl: request.mediaServers[0].serverUrl })]
    })));
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ mediaServers: [mediaServer({ serverUrl: "http://192.168.1.10:8096" })] })),
      saveWebSettings
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));
    await user.click(screen.getByRole("button", { name: "Edit Home" }));
    const url = screen.getByLabelText("Server URL");

    fireEvent.focus(url);
    fireEvent.change(url, { target: { value: "http://192.168.1.1:8096" } });
    expect(screen.getByText(/a new url needs the api key again/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Watch folders"), { target: { value: "/media/tv" } });
    await waitFor(() => expect(saveWebSettings).toHaveBeenCalledTimes(1), { timeout: 2500 });
    expect(saveWebSettings.mock.calls[0][0].watchFolders).toEqual(["/media/tv"]);
    expect(saveWebSettings.mock.calls[0][0].mediaServers[0].serverUrl).toBe("http://192.168.1.10:8096");

    fireEvent.blur(url);
    await waitFor(() => expect(saveWebSettings).toHaveBeenCalledTimes(2), { timeout: 2500 });
    expect(saveWebSettings.mock.calls[1][0].mediaServers[0].serverUrl).toBe("http://192.168.1.1:8096");
  });

  /// The warning must agree with the backend, which drops the key: paths are
  /// case-sensitive, a default port is no change.
  it("compares URLs the way the backend does", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings({ mediaServers: [mediaServer({ serverUrl: "http://jellyfin.local/Jellyfin" })] }))
    });
    await user.click(await screen.findByRole("button", { name: /^library$/i }));
    await user.click(screen.getByRole("button", { name: "Edit Home" }));
    const url = screen.getByLabelText("Server URL");

    fireEvent.change(url, { target: { value: "HTTP://Jellyfin.local:80/Jellyfin/" } });
    expect(screen.queryByText(/a new url needs the api key again/i)).not.toBeInTheDocument();
    fireEvent.change(url, { target: { value: "http://jellyfin.local/jellyfin" } });
    expect(screen.getByText(/a new url needs the api key again/i)).toBeInTheDocument();
  });

  /// Without `crypto.randomUUID` (plain HTTP on a LAN address) the new server
  /// got an id the backend replaced, so Sync could not find it after saving.
  it("syncs a server added where crypto.randomUUID is missing", async () => {
    const user = userEvent.setup();
    const realCrypto = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: realCrypto.getRandomValues.bind(realCrypto) });
    try {
      const saveWebSettings = vi.fn().mockImplementation((request) => Promise.resolve(settings({
        mediaServers: request.mediaServers.map((server: { id: string }) => mediaServer({
          id: uuidPattern.test(server.id) ? server.id : "0198c1d2-0000-7000-8000-0000000000ff"
        }))
      })));
      const syncMediaServerLibraries = vi.fn((id: string) => Promise.resolve({
        server: mediaServer({ id }),
        libraries: [],
        status: "Sync complete for Home: 0 library path(s)."
      }));
      renderWithBackend(<SettingsPage />, {
        getStatus: () => Promise.resolve(status),
        getWebSettings: () => Promise.resolve(settings()),
        saveWebSettings,
        syncMediaServerLibraries
      });
      await user.click(await screen.findByRole("button", { name: /^library$/i }));
      await user.click(screen.getByRole("button", { name: "Add server" }));
      await user.clear(screen.getByLabelText("Name"));
      await user.type(screen.getByLabelText("Name"), "Home");
      fireEvent.change(screen.getByLabelText("Server URL"), { target: { value: "http://jellyfin.local:8096" } });
      await user.click(screen.getByRole("button", { name: "Add Server" }));
      await user.click(screen.getByRole("button", { name: "Sync libraries for Home" }));

      await waitFor(() => expect(syncMediaServerLibraries).toHaveBeenCalled());
      expect(syncMediaServerLibraries.mock.calls[0][0]).toMatch(uuidPattern);
      expect(syncMediaServerLibraries.mock.calls[0][0]).toBe(saveWebSettings.mock.calls.at(-1)?.[0].mediaServers[0].id);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Settings attribution", () => {
  /// TMDB's API terms require this notice. The Avalonia About tab carried it;
  /// when that UI was deleted this became the only place it can appear.
  it("shows the notice TMDB's terms require", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings())
    });

    await user.click(await screen.findByRole("button", { name: /^about$/i }));

    expect(
      await screen.findByText(
        /this product uses the TMDB API but is not endorsed or certified by TMDB\./i
      )
    ).toBeInTheDocument();
  });

  it("credits every provider and tool it relies on", async () => {
    const user = userEvent.setup();
    renderWithBackend(<SettingsPage />, {
      getStatus: () => Promise.resolve(status),
      getWebSettings: () => Promise.resolve(settings())
    });

    await user.click(await screen.findByRole("button", { name: /^about$/i }));

    for (const name of ["TMDB", "TheTVDB", "MKVToolNix", "FFmpeg"]) {
      expect(await screen.findByAltText(`${name} logo`)).toBeInTheDocument();
    }
  });
});
