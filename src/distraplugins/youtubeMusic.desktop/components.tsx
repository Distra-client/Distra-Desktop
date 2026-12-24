/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { CopyIcon, LinkIcon, OpenExternalIcon } from "@components/Icons";
import { copyWithToast, openImageModal } from "@utils/discord";
import { classes } from "@utils/misc";
import { Activity, User } from "@vencord/discord-types";
import { ContextMenuApi, Menu, React, Tooltip, UserStore } from "@webpack/common";

import { settings } from "./settings";
import {
    clearQueue,
    enqueueAllFavoriteSongs,
    enqueuePlaylist,
    enqueueSong,
    fetchYtmPlaylist,
    fetchYtmVideo,
    isListeningActivity,
    isPlaylistFavorited,
    isSongFavorited,
    openCurrentExternal,
    parseYouTubeUrl,
    playAllFavoriteSongs,
    playNext,
    playPlaylistNow,
    playPrev,
    playQueueIndex,
    playSongNow,
    removeQueueIndex,
    resyncNow,
    searchYtmPlaylists,
    searchYtmSongs,
    seekTo,
    setVolume,
    startListeningAlong,
    stopPlayback,
    toggleFavoriteCurrentTrack,
    toggleFavoritePlaylist,
    toggleFavoriteSong,
    toggleMute,
    togglePause,
    useYtmState,
} from "./store";
import type { SearchPlaylistResult, SearchSongResult } from "./types";

// ===== Clean Minimal SVG Icons =====

function HeadphonesIcon({ className }: { className?: string; }) {
    return (
        <svg className={className} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
            <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
        </svg>
    );
}

function SearchIcon() {
    return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <line x1="20" y1="20" x2="16.65" y2="16.65" />
        </svg>
    );
}

function PlayIcon({ size = 14 }: { size?: number; }) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M8 6.82v10.36c0 .79.87 1.27 1.54.84l8.14-5.18c.62-.39.62-1.29 0-1.69L9.54 5.98C8.87 5.55 8 6.03 8 6.82z" />
        </svg>
    );
}

function PauseIcon({ size = 16 }: { size?: number; }) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M8 19c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2s-2 .9-2 2v10c0 1.1.9 2 2 2zm6-12v10c0 1.1.9 2 2 2s2-.9 2-2V7c0-1.1-.9-2-2-2s-2 .9-2 2z" />
        </svg>
    );
}

function QueueAddIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="4" y1="6" x2="14" y2="6" />
            <line x1="4" y1="12" x2="11" y2="12" />
            <line x1="4" y1="18" x2="11" y2="18" />
            <line x1="17" y1="11" x2="17" y2="19" />
            <line x1="13" y1="15" x2="21" y2="15" />
        </svg>
    );
}

function QueueListIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="4" y1="6" x2="20" y2="6" />
            <line x1="4" y1="12" x2="20" y2="12" />
            <line x1="4" y1="18" x2="14" y2="18" />
        </svg>
    );
}

function PrevIcon() {
    return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M7 6c.55 0 1 .45 1 1v10c0 .55-.45 1-1 1s-1-.45-1-1V7c0-.55.45-1 1-1zm3.66 6.82l5.77 4.07c.66.47 1.58-.01 1.58-.82V7.93c0-.81-.91-1.28-1.58-.82l-5.77 4.07c-.57.4-.57 1.24 0 1.64z" />
        </svg>
    );
}

function NextIcon() {
    return (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M7.58 16.89l5.77-4.07c.56-.4.56-1.24 0-1.63L7.58 7.11C6.91 6.65 6 7.12 6 7.93v8.14c0 .81.91 1.28 1.58.82zM16 7v10c0 .55.45 1 1 1s1-.45 1-1V7c0-.55-.45-1-1-1s-1 .45-1 1z" />
        </svg>
    );
}

function ResyncIcon() {
    return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <polyline points="21 3 21 9 15 9" />
        </svg>
    );
}

function VolumeIcon({ muted, low }: { muted: boolean; low: boolean; }) {
    if (muted) {
        return (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <line x1="23" y1="9" x2="17" y2="15" />
                <line x1="17" y1="9" x2="23" y2="15" />
            </svg>
        );
    }
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            {!low && <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />}
        </svg>
    );
}

function CloseIcon({ size = 13 }: { size?: number; }) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
    );
}

function BackIcon() {
    return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="15 18 9 12 15 6" />
        </svg>
    );
}

function MusicNoteIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9 18V5l12-2v13" />
            <circle cx="6" cy="18" r="3" />
            <circle cx="18" cy="16" r="3" />
        </svg>
    );
}

function StarIcon({ filled = false, size = 13 }: { filled?: boolean; size?: number; }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill={filled ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
        >
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
        </svg>
    );
}

function formatTime(sec: number): string {
    const safe = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${m}:${s < 10 ? "0" : ""}${s}`;
}

// ===== Sleek Custom Volume Slider =====

function VolumeControl({ volume, muted }: { volume: number; muted: boolean; }) {
    const sliderRef = React.useRef<HTMLDivElement>(null);
    const [dragging, setDragging] = React.useState(false);

    const displayPct = muted ? 0 : Math.round(volume * 100);

    const updateFromClientX = (clientX: number) => {
        const el = sliderRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0) return;
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        void setVolume(ratio);
    };

    const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        updateFromClientX(e.clientX);
    };

    const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!dragging) return;
        updateFromClientX(e.clientX);
    };

    const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
        if (!dragging) return;
        setDragging(false);
        try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { }
    };

    const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
        e.preventDefault();
        const step = e.deltaY < 0 ? 0.05 : -0.05;
        void setVolume((muted ? 0 : volume) + step);
    };

    return (
        <div className="distra-ytm-vol-wrap" onWheel={onWheel}>
            <Tooltip text={muted ? "Unmute" : `Mute (${displayPct}%)`}>
                {props => (
                    <button
                        {...props}
                        type="button"
                        className="distra-ytm-icon-btn"
                        onClick={() => void toggleMute()}
                    >
                        <VolumeIcon muted={muted || volume === 0} low={volume < 0.45} />
                    </button>
                )}
            </Tooltip>
            <Tooltip text={`Volume: ${displayPct}%`}>
                {props => (
                    <div
                        {...props}
                        ref={sliderRef}
                        role="slider"
                        aria-label="YouTube Music Volume"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={displayPct}
                        className={classes("distra-ytm-vol-slider", dragging && "distra-ytm-vol-dragging")}
                        onPointerDown={onPointerDown}
                        onPointerMove={onPointerMove}
                        onPointerUp={onPointerUp}
                        onPointerCancel={onPointerUp}
                    >
                        <div className="distra-ytm-vol-track">
                            <div className="distra-ytm-vol-fill" style={{ width: `${displayPct}%` }} />
                        </div>
                        <div className="distra-ytm-vol-thumb" style={{ left: `${displayPct}%` }} />
                    </div>
                )}
            </Tooltip>
        </div>
    );
}

// ===== Profile Card Listen Along Button =====

export function ListenAlongCardButton({
    user,
    activity,
    modal = false,
}: {
    user: User;
    activity: Activity;
    modal?: boolean;
}) {
    const state = useYtmState();
    const [hovered, setHovered] = React.useState(false);

    const currentUserId = UserStore.getCurrentUser()?.id;
    if (!user?.id || user.id === currentUserId || !isListeningActivity(activity)) {
        return null;
    }

    const isThisHost = state.mode === "listen-along" && state.hostUserId === user.id;
    const isBusy = isThisHost && (state.status === "resolving" || state.status === "buffering");

    const label = !isThisHost
        ? "Listen Along"
        : isBusy
            ? (state.status === "resolving" ? "Finding track..." : "Syncing...")
            : hovered
                ? "Stop Listening"
                : "Listening Along";

    const tooltip = isThisHost
        ? "Click to stop listening along"
        : "Listen along in sync via YouTube Music (no Spotify Premium needed)";

    const onClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (isThisHost) {
            void stopPlayback();
        } else {
            void startListeningAlong(user.id, activity);
        }
    };

    return (
        <Tooltip text={tooltip}>
            {props => (
                <button
                    {...props}
                    type="button"
                    className={classes(
                        "distra-ytm-card-btn",
                        modal && "distra-ytm-card-btn-modal",
                        isThisHost && "distra-ytm-card-btn-active",
                        isBusy && "distra-ytm-card-btn-loading"
                    )}
                    onClick={onClick}
                    onMouseEnter={() => setHovered(true)}
                    onMouseLeave={() => setHovered(false)}
                >
                    {isThisHost ? (
                        <span className={classes("distra-ytm-dot", isBusy && "distra-ytm-dot-pulse")} />
                    ) : (
                        <HeadphonesIcon className="distra-ytm-card-btn-icon" />
                    )}
                    <span>{label}</span>
                </button>
            )}
        </Tooltip>
    );
}

// ===== Track Context Menu =====

function TrackContextMenu({ title, artist, videoId }: { title: string; artist: string; videoId?: string; }) {
    const fav = isSongFavorited(videoId);
    return (
        <Menu.Menu
            navId="distra-ytm-track-menu"
            onClose={ContextMenuApi.closeContextMenu}
            aria-label="YouTube Music Track Menu"
        >
            {videoId && (
                <Menu.MenuItem
                    id="distra-ytm-fav-current"
                    label={fav ? "Remove from Favorites" : "Add to Favorites"}
                    action={() => toggleFavoriteCurrentTrack()}
                />
            )}
            <Menu.MenuItem
                id="distra-ytm-copy-song"
                label="Copy Track Name"
                action={() => copyWithToast(artist ? `${artist} - ${title}` : title)}
                icon={CopyIcon}
                leadingAccessory={{ type: "icon", icon: CopyIcon }}
            />
            {videoId && (
                <>
                    <Menu.MenuItem
                        id="distra-ytm-copy-link"
                        label="Copy YouTube Music Link"
                        action={() => copyWithToast(`https://music.youtube.com/watch?v=${videoId}`)}
                        icon={LinkIcon}
                        leadingAccessory={{ type: "icon", icon: LinkIcon }}
                    />
                    <Menu.MenuItem
                        id="distra-ytm-open"
                        label="Open on YouTube Music"
                        action={() => void openCurrentExternal()}
                        icon={OpenExternalIcon}
                        leadingAccessory={{ type: "icon", icon: OpenExternalIcon }}
                    />
                </>
            )}
        </Menu.Menu>
    );
}

// ===== Song & Playlist Rows =====

function SongRow({
    song,
    isPlaying = false,
    favorited = false,
}: {
    song: SearchSongResult;
    isPlaying?: boolean;
    favorited?: boolean;
}) {
    const sub = [song.artist, song.durationText].filter(Boolean).join(" · ");
    return (
        <div className={classes("distra-ytm-row", isPlaying && "distra-ytm-row-playing")}>
            <div className="distra-ytm-thumb-wrap" onClick={() => void playSongNow(song)}>
                {song.coverUrl ? (
                    <img className="distra-ytm-thumb" src={song.coverUrl} alt="" loading="lazy" />
                ) : (
                    <div className="distra-ytm-thumb-fallback"><MusicNoteIcon /></div>
                )}
            </div>
            <div className="distra-ytm-row-meta" onClick={() => void playSongNow(song)} title={`${song.title} — ${song.artist}`}>
                <span className="distra-ytm-row-title">{song.title}</span>
                <span className="distra-ytm-row-sub">{sub}</span>
            </div>
            <div className="distra-ytm-row-actions">
                <Tooltip text={favorited ? "Remove from Favorites" : "Favorite song"}>
                    {props => (
                        <button
                            {...props}
                            type="button"
                            className={classes("distra-ytm-row-btn", "distra-ytm-star-btn", favorited && "distra-ytm-star-active")}
                            onClick={e => {
                                e.stopPropagation();
                                toggleFavoriteSong(song);
                            }}
                        >
                            <StarIcon filled={favorited} size={13} />
                        </button>
                    )}
                </Tooltip>
                <Tooltip text="Play now">
                    {props => (
                        <button
                            {...props}
                            type="button"
                            className="distra-ytm-row-btn distra-ytm-row-btn-play"
                            onClick={e => {
                                e.stopPropagation();
                                void playSongNow(song);
                            }}
                        >
                            <PlayIcon size={14} />
                        </button>
                    )}
                </Tooltip>
                <Tooltip text="Add to queue">
                    {props => (
                        <button
                            {...props}
                            type="button"
                            className="distra-ytm-row-btn"
                            onClick={e => {
                                e.stopPropagation();
                                void enqueueSong(song);
                            }}
                        >
                            <QueueAddIcon />
                        </button>
                    )}
                </Tooltip>
            </div>
        </div>
    );
}

function PlaylistRow({
    playlist,
    favorited = false,
    onOpen,
}: {
    playlist: SearchPlaylistResult;
    favorited?: boolean;
    onOpen: (pl: SearchPlaylistResult) => void;
}) {
    return (
        <div className="distra-ytm-row">
            <div className="distra-ytm-thumb-wrap" onClick={() => onOpen(playlist)}>
                {playlist.coverUrl ? (
                    <img className="distra-ytm-thumb" src={playlist.coverUrl} alt="" loading="lazy" />
                ) : (
                    <div className="distra-ytm-thumb-fallback"><QueueListIcon /></div>
                )}
            </div>
            <div className="distra-ytm-row-meta" onClick={() => onOpen(playlist)} title={playlist.title}>
                <span className="distra-ytm-row-title">{playlist.title}</span>
                <span className="distra-ytm-row-sub">{playlist.subtitle || "Playlist"}</span>
            </div>
            <div className="distra-ytm-row-actions">
                <Tooltip text={favorited ? "Remove from Favorites" : "Favorite playlist"}>
                    {props => (
                        <button
                            {...props}
                            type="button"
                            className={classes("distra-ytm-row-btn", "distra-ytm-star-btn", favorited && "distra-ytm-star-active")}
                            onClick={e => {
                                e.stopPropagation();
                                toggleFavoritePlaylist(playlist);
                            }}
                        >
                            <StarIcon filled={favorited} size={13} />
                        </button>
                    )}
                </Tooltip>
                <Tooltip text="Play playlist now">
                    {props => (
                        <button
                            {...props}
                            type="button"
                            className="distra-ytm-row-btn distra-ytm-row-btn-play"
                            onClick={e => {
                                e.stopPropagation();
                                void playPlaylistNow(playlist.browseId, playlist.title);
                            }}
                        >
                            <PlayIcon size={14} />
                        </button>
                    )}
                </Tooltip>
                <Tooltip text="Queue playlist">
                    {props => (
                        <button
                            {...props}
                            type="button"
                            className="distra-ytm-row-btn"
                            onClick={e => {
                                e.stopPropagation();
                                void enqueuePlaylist(playlist.browseId, playlist.title);
                            }}
                        >
                            <QueueAddIcon />
                        </button>
                    )}
                </Tooltip>
            </div>
        </div>
    );
}

// ===== Main Docked YouTube Music Bar + Search / Playlist / Queue / Favorites Popup =====

type PanelTab = "songs" | "playlists" | "favorites" | "queue";

export function YouTubeMusicDock({ includeFallbackPlayer = false }: { includeFallbackPlayer?: boolean; }) {
    const state = useYtmState();
    const { showSearchBar, showMatchBadge } = settings.use(["showSearchBar", "showMatchBadge"]);

    const [query, setQuery] = React.useState("");
    const [panelOpen, setPanelOpen] = React.useState(false);
    const [tab, setTab] = React.useState<PanelTab>("songs");
    const [loading, setLoading] = React.useState(false);
    const [songs, setSongs] = React.useState<SearchSongResult[]>([]);
    const [playlists, setPlaylists] = React.useState<SearchPlaylistResult[]>([]);
    const [openedPlaylist, setOpenedPlaylist] = React.useState<{ id: string; title: string; subtitle?: string; coverUrl?: string; tracks: SearchSongResult[]; } | null>(null);
    const [forceSearchInLA, setForceSearchInLA] = React.useState(false);

    const searchSeqRef = React.useRef(0);
    const inputRef = React.useRef<HTMLInputElement>(null);

    const runSearch = React.useCallback(async (raw: string, activeTab: PanelTab) => {
        const trimmed = raw.trim();
        if (!trimmed) {
            setSongs([]);
            setPlaylists([]);
            setOpenedPlaylist(null);
            setLoading(false);
            return;
        }

        const seq = ++searchSeqRef.current;
        setLoading(true);
        setOpenedPlaylist(null);

        const parsedUrl = parseYouTubeUrl(trimmed);
        if (parsedUrl?.type === "playlist") {
            setTab("playlists");
            const pl = await fetchYtmPlaylist(parsedUrl.listId);
            if (seq !== searchSeqRef.current) return;
            setOpenedPlaylist({ id: parsedUrl.listId, title: pl.title, coverUrl: pl.tracks[0]?.coverUrl, tracks: pl.tracks });
            setLoading(false);
            return;
        }
        if (parsedUrl?.type === "video") {
            setTab("songs");
            const track = await fetchYtmVideo(parsedUrl.videoId);
            if (seq !== searchSeqRef.current) return;
            setSongs(track ? [track] : []);
            setLoading(false);
            return;
        }

        if (activeTab === "playlists") {
            const res = await searchYtmPlaylists(trimmed);
            if (seq !== searchSeqRef.current) return;
            setPlaylists(res);
        } else {
            const res = await searchYtmSongs(trimmed);
            if (seq !== searchSeqRef.current) return;
            setSongs(res);
        }
        setLoading(false);
    }, []);

    // Debounced search on query / tab change
    React.useEffect(() => {
        if (!panelOpen || tab === "queue" || tab === "favorites") return;
        const trimmed = query.trim();
        if (!trimmed) {
            setSongs([]);
            setPlaylists([]);
            setOpenedPlaylist(null);
            setLoading(false);
            return;
        }
        const timer = setTimeout(() => {
            void runSearch(trimmed, tab);
        }, 320);
        return () => clearTimeout(timer);
    }, [query, tab, panelOpen, runSearch]);

    // Reset search override when Listen Along stops
    React.useEffect(() => {
        if (state.mode !== "listen-along") setForceSearchInLA(false);
    }, [state.mode]);

    const openPlaylistDetails = async (pl: SearchPlaylistResult) => {
        const seq = ++searchSeqRef.current;
        setLoading(true);
        const res = await fetchYtmPlaylist(pl.browseId);
        if (seq !== searchSeqRef.current) return;
        setOpenedPlaylist({
            id: pl.browseId,
            title: pl.title || res.title,
            subtitle: pl.subtitle,
            coverUrl: pl.coverUrl || res.tracks[0]?.coverUrl,
            tracks: res.tracks,
        });
        setLoading(false);
    };

    const isListenAlong = state.mode === "listen-along";
    const isActive = state.mode !== "idle";

    if (!showSearchBar && !isActive) return null;

    const statusText = (() => {
        if (state.status === "resolving") return "Matching...";
        if (state.status === "buffering") return "Syncing...";
        if (state.status === "error") return "No match";
        if (showMatchBadge && state.resolved) return `${state.resolved.score}%`;
        return "";
    })();

    const matchTooltip = state.resolved
        ? `Matched on YouTube Music (${state.resolved.score}% confidence): ${state.resolved.title} — ${state.resolved.artist}`
        : undefined;

    const showSearchRow = !isListenAlong || forceSearchInLA;

    return (
        <div
            id="distra-ytm-dock"
            onContextMenu={e => {
                if (!state.currentTrack) return;
                ContextMenuApi.openContextMenu(e, () => (
                    <TrackContextMenu
                        title={state.currentTrack!.title}
                        artist={state.currentTrack!.artist}
                        videoId={state.currentTrack!.videoId || undefined}
                    />
                ));
            }}
        >
            {/* Popup Search / Playlists / Queue panel (shares height/width rhythm of Lyrics + Controls) */}
            {panelOpen && (
                <div className="distra-ytm-panel">
                    <div className="distra-ytm-panel-tabs">
                        <div className="distra-ytm-tab-group">
                            <button
                                type="button"
                                className={classes("distra-ytm-tab", tab === "songs" && "distra-ytm-tab-active")}
                                onClick={() => {
                                    setTab("songs");
                                    setOpenedPlaylist(null);
                                }}
                            >
                                Songs
                            </button>
                            <button
                                type="button"
                                className={classes("distra-ytm-tab", tab === "playlists" && "distra-ytm-tab-active")}
                                onClick={() => {
                                    setTab("playlists");
                                    setOpenedPlaylist(null);
                                }}
                            >
                                Playlists
                            </button>
                            <button
                                type="button"
                                className={classes("distra-ytm-tab", tab === "favorites" && "distra-ytm-tab-active")}
                                onClick={() => {
                                    setTab("favorites");
                                    setOpenedPlaylist(null);
                                }}
                            >
                                ★{(state.favoriteSongs.length + state.favoritePlaylists.length) > 0 ? ` ${state.favoriteSongs.length + state.favoritePlaylists.length}` : ""}
                            </button>
                            <button
                                type="button"
                                className={classes("distra-ytm-tab", tab === "queue" && "distra-ytm-tab-active")}
                                onClick={() => {
                                    setTab("queue");
                                    setOpenedPlaylist(null);
                                }}
                            >
                                Queue{state.queue.length > 0 ? ` (${state.queue.length})` : ""}
                            </button>
                        </div>
                        <Tooltip text="Close">
                            {props => (
                                <button
                                    {...props}
                                    type="button"
                                    className="distra-ytm-icon-btn"
                                    onClick={() => {
                                        setPanelOpen(false);
                                        setForceSearchInLA(false);
                                    }}
                                >
                                    <CloseIcon size={12} />
                                </button>
                            )}
                        </Tooltip>
                    </div>

                    <div className="distra-ytm-panel-body">
                        {tab === "queue" ? (
                            <>
                                {state.currentTrack && (
                                    <>
                                        <div className="distra-ytm-section-label">
                                            <span>{isListenAlong ? `Listening with ${state.hostName}` : "Now Playing"}</span>
                                        </div>
                                        <div className="distra-ytm-row distra-ytm-row-playing">
                                            <div className="distra-ytm-thumb-wrap">
                                                {state.currentTrack.coverUrl ? (
                                                    <img className="distra-ytm-thumb" src={state.currentTrack.coverUrl} alt="" />
                                                ) : (
                                                    <div className="distra-ytm-thumb-fallback"><MusicNoteIcon /></div>
                                                )}
                                            </div>
                                            <div className="distra-ytm-row-meta">
                                                <span className="distra-ytm-row-title">{state.currentTrack.title}</span>
                                                <span className="distra-ytm-row-sub">{state.currentTrack.artist}</span>
                                            </div>
                                            {state.currentTrack.videoId && (
                                                <div className="distra-ytm-row-actions">
                                                    <Tooltip text={isSongFavorited(state.currentTrack.videoId) ? "Remove from Favorites" : "Favorite song"}>
                                                        {props => (
                                                            <button
                                                                {...props}
                                                                type="button"
                                                                className={classes(
                                                                    "distra-ytm-row-btn",
                                                                    "distra-ytm-star-btn",
                                                                    isSongFavorited(state.currentTrack!.videoId) && "distra-ytm-star-active"
                                                                )}
                                                                onClick={() => toggleFavoriteCurrentTrack()}
                                                            >
                                                                <StarIcon filled={isSongFavorited(state.currentTrack!.videoId)} size={13} />
                                                            </button>
                                                        )}
                                                    </Tooltip>
                                                </div>
                                            )}
                                        </div>
                                    </>
                                )}
                                <div className="distra-ytm-section-label">
                                    <span>Up Next</span>
                                    {state.queue.length > 0 && (
                                        <button type="button" className="distra-ytm-text-btn" onClick={() => clearQueue()}>
                                            Clear
                                        </button>
                                    )}
                                </div>
                                {state.queue.length === 0 ? (
                                    <div className="distra-ytm-panel-empty">
                                        Queue is empty — search songs or paste a playlist link below.
                                    </div>
                                ) : (
                                    state.queue.map((item, idx) => (
                                        <div key={item.id} className="distra-ytm-row">
                                            <div className="distra-ytm-thumb-wrap" onClick={() => void playQueueIndex(idx)}>
                                                {item.coverUrl ? (
                                                    <img className="distra-ytm-thumb" src={item.coverUrl} alt="" loading="lazy" />
                                                ) : (
                                                    <div className="distra-ytm-thumb-fallback"><MusicNoteIcon /></div>
                                                )}
                                            </div>
                                            <div className="distra-ytm-row-meta" onClick={() => void playQueueIndex(idx)}>
                                                <span className="distra-ytm-row-title">{item.title}</span>
                                                <span className="distra-ytm-row-sub">{item.artist}</span>
                                            </div>
                                            <div className="distra-ytm-row-actions">
                                                <Tooltip text="Play now">
                                                    {props => (
                                                        <button
                                                            {...props}
                                                            type="button"
                                                            className="distra-ytm-row-btn distra-ytm-row-btn-play"
                                                            onClick={() => void playQueueIndex(idx)}
                                                        >
                                                            <PlayIcon size={13} />
                                                        </button>
                                                    )}
                                                </Tooltip>
                                                <Tooltip text="Remove from queue">
                                                    {props => (
                                                        <button
                                                            {...props}
                                                            type="button"
                                                            className="distra-ytm-row-btn"
                                                            onClick={() => removeQueueIndex(idx)}
                                                        >
                                                            <CloseIcon size={12} />
                                                        </button>
                                                    )}
                                                </Tooltip>
                                            </div>
                                        </div>
                                    ))
                                )}
                            </>
                        ) : openedPlaylist ? (
                            <>
                                <div className="distra-ytm-playlist-bar">
                                    <Tooltip text="Back">
                                        {props => (
                                            <button
                                                {...props}
                                                type="button"
                                                className="distra-ytm-icon-btn"
                                                onClick={() => setOpenedPlaylist(null)}
                                            >
                                                <BackIcon />
                                            </button>
                                        )}
                                    </Tooltip>
                                    <span className="distra-ytm-playlist-bar-title" title={openedPlaylist.title}>
                                        {openedPlaylist.title}
                                    </span>
                                    <Tooltip text={isPlaylistFavorited(openedPlaylist.id) ? "Remove playlist from Favorites" : "Favorite playlist"}>
                                        {props => (
                                            <button
                                                {...props}
                                                type="button"
                                                className={classes(
                                                    "distra-ytm-icon-btn",
                                                    "distra-ytm-star-btn",
                                                    isPlaylistFavorited(openedPlaylist.id) && "distra-ytm-star-active"
                                                )}
                                                onClick={() => toggleFavoritePlaylist({
                                                    browseId: openedPlaylist.id,
                                                    title: openedPlaylist.title,
                                                    subtitle: openedPlaylist.subtitle || `${openedPlaylist.tracks.length} tracks`,
                                                    coverUrl: openedPlaylist.coverUrl,
                                                })}
                                            >
                                                <StarIcon filled={isPlaylistFavorited(openedPlaylist.id)} size={13} />
                                            </button>
                                        )}
                                    </Tooltip>
                                    <Tooltip text="Play playlist now">
                                        {props => (
                                            <button
                                                {...props}
                                                type="button"
                                                className="distra-ytm-icon-btn"
                                                onClick={() => void playPlaylistNow(openedPlaylist.id, openedPlaylist.title)}
                                            >
                                                <PlayIcon size={13} />
                                            </button>
                                        )}
                                    </Tooltip>
                                    <Tooltip text="Queue all tracks">
                                        {props => (
                                            <button
                                                {...props}
                                                type="button"
                                                className="distra-ytm-icon-btn"
                                                onClick={() => void enqueuePlaylist(openedPlaylist.id, openedPlaylist.title)}
                                            >
                                                <QueueAddIcon />
                                            </button>
                                        )}
                                    </Tooltip>
                                </div>
                                {loading ? (
                                    <div className="distra-ytm-panel-empty">Loading playlist...</div>
                                ) : openedPlaylist.tracks.length === 0 ? (
                                    <div className="distra-ytm-panel-empty">No playable tracks found in playlist.</div>
                                ) : (
                                    openedPlaylist.tracks.map(song => (
                                        <SongRow
                                            key={song.videoId}
                                            song={song}
                                            isPlaying={state.currentTrack?.videoId === song.videoId}
                                            favorited={isSongFavorited(song.videoId)}
                                        />
                                    ))
                                )}
                            </>
                        ) : tab === "favorites" ? (
                            state.favoritePlaylists.length === 0 && state.favoriteSongs.length === 0 ? (
                                <div className="distra-ytm-panel-empty">
                                    No favorites yet — click ★ on any song or playlist to save it here.
                                </div>
                            ) : (
                                <>
                                    {state.favoritePlaylists.length > 0 && (
                                        <>
                                            <div className="distra-ytm-section-label">
                                                <span>Favorite Playlists ({state.favoritePlaylists.length})</span>
                                            </div>
                                            {state.favoritePlaylists.map(pl => (
                                                <PlaylistRow
                                                    key={pl.browseId}
                                                    playlist={pl}
                                                    favorited
                                                    onOpen={p => void openPlaylistDetails(p)}
                                                />
                                            ))}
                                        </>
                                    )}
                                    {state.favoriteSongs.length > 0 && (
                                        <>
                                            <div className="distra-ytm-section-label">
                                                <span>Favorite Songs ({state.favoriteSongs.length})</span>
                                                <div className="distra-ytm-section-actions">
                                                    <button type="button" className="distra-ytm-text-btn" onClick={() => void playAllFavoriteSongs()}>
                                                        Play All
                                                    </button>
                                                    <button type="button" className="distra-ytm-text-btn" onClick={() => void enqueueAllFavoriteSongs()}>
                                                        Queue All
                                                    </button>
                                                </div>
                                            </div>
                                            {state.favoriteSongs.map(song => (
                                                <SongRow
                                                    key={song.videoId}
                                                    song={song}
                                                    isPlaying={state.currentTrack?.videoId === song.videoId}
                                                    favorited
                                                />
                                            ))}
                                        </>
                                    )}
                                </>
                            )
                        ) : loading ? (
                            <div className="distra-ytm-panel-empty">Searching YouTube Music...</div>
                        ) : !query.trim() ? (
                            <div className="distra-ytm-panel-empty">
                                Type a song, artist, or paste a YouTube Music link.
                            </div>
                        ) : tab === "playlists" ? (
                            playlists.length === 0 ? (
                                <div className="distra-ytm-panel-empty">No playlists found for "{query.trim()}".</div>
                            ) : (
                                playlists.map(pl => (
                                    <PlaylistRow
                                        key={pl.browseId}
                                        playlist={pl}
                                        favorited={isPlaylistFavorited(pl.browseId)}
                                        onOpen={p => void openPlaylistDetails(p)}
                                    />
                                ))
                            )
                        ) : songs.length === 0 ? (
                            <div className="distra-ytm-panel-empty">No songs found for "{query.trim()}".</div>
                        ) : (
                            songs.map(song => (
                                <SongRow
                                    key={song.videoId}
                                    song={song}
                                    isPlaying={state.currentTrack?.videoId === song.videoId}
                                    favorited={isSongFavorited(song.videoId)}
                                />
                            ))
                        )}
                    </div>
                </div>
            )}

            {/* Always-visible mini bar: Search bar when solo/idle, Host status strip when Listening Along */}
            <div className="distra-ytm-bar">
                {showSearchRow ? (
                    <>
                        <div className="distra-ytm-search-wrap">
                            <span className="distra-ytm-search-icon"><SearchIcon /></span>
                            <input
                                ref={inputRef}
                                type="text"
                                className="distra-ytm-search-input"
                                placeholder="Search YouTube Music..."
                                value={query}
                                onFocus={() => {
                                    if (query.trim()) setPanelOpen(true);
                                }}
                                onChange={e => {
                                    const val = e.currentTarget.value;
                                    setQuery(val);
                                    if (val.trim()) {
                                        if (tab === "queue" || tab === "favorites") setTab("songs");
                                        setPanelOpen(true);
                                    }
                                }}
                                onKeyDown={e => {
                                    if (e.key === "Enter" && query.trim()) {
                                        const searchTab = (tab === "queue" || tab === "favorites") ? "songs" : tab;
                                        if (tab !== searchTab) setTab(searchTab);
                                        setPanelOpen(true);
                                        void runSearch(query, searchTab);
                                    } else if (e.key === "Escape") {
                                        setPanelOpen(false);
                                        setForceSearchInLA(false);
                                        inputRef.current?.blur();
                                    }
                                }}
                            />
                            {query && (
                                <button
                                    type="button"
                                    className="distra-ytm-clear-btn"
                                    aria-label="Clear search"
                                    onClick={() => {
                                        setQuery("");
                                        setSongs([]);
                                        setPlaylists([]);
                                        setOpenedPlaylist(null);
                                        inputRef.current?.focus();
                                    }}
                                >
                                    <CloseIcon size={11} />
                                </button>
                            )}
                        </div>

                        <div className="distra-ytm-bar-actions">
                            <Tooltip text={panelOpen && tab === "favorites" ? "Close Favorites" : "Favorites"}>
                                {props => (
                                    <button
                                        {...props}
                                        type="button"
                                        className={classes(
                                            "distra-ytm-icon-btn",
                                            "distra-ytm-star-btn",
                                            panelOpen && tab === "favorites" && "distra-ytm-icon-btn-active",
                                            isActive && isSongFavorited(state.currentTrack?.videoId) && "distra-ytm-star-active"
                                        )}
                                        onClick={() => {
                                            if (panelOpen && tab === "favorites") {
                                                setPanelOpen(false);
                                            } else {
                                                setTab("favorites");
                                                setOpenedPlaylist(null);
                                                setPanelOpen(true);
                                            }
                                        }}
                                    >
                                        <StarIcon filled={isActive && isSongFavorited(state.currentTrack?.videoId)} size={13} />
                                    </button>
                                )}
                            </Tooltip>

                            <Tooltip text={panelOpen && tab === "queue" ? "Close Queue" : `Queue (${state.queue.length})`}>
                                {props => (
                                    <button
                                        {...props}
                                        type="button"
                                        className={classes("distra-ytm-icon-btn", panelOpen && tab === "queue" && "distra-ytm-icon-btn-active")}
                                        onClick={() => {
                                            if (panelOpen && tab === "queue") {
                                                setPanelOpen(false);
                                            } else {
                                                setTab("queue");
                                                setPanelOpen(true);
                                            }
                                        }}
                                    >
                                        <QueueListIcon />
                                        {state.queue.length > 0 && (
                                            <span className="distra-ytm-queue-badge">
                                                {state.queue.length > 99 ? "99" : state.queue.length}
                                            </span>
                                        )}
                                    </button>
                                )}
                            </Tooltip>

                            {isActive && <VolumeControl volume={state.volume} muted={state.muted} />}

                            {isActive && (
                                <Tooltip text={isListenAlong ? "Back to Listen Along bar" : "Stop playback"}>
                                    {props => (
                                        <button
                                            {...props}
                                            type="button"
                                            className={classes("distra-ytm-icon-btn", !isListenAlong && "distra-ytm-stop-btn")}
                                            onClick={() => {
                                                if (isListenAlong) {
                                                    setForceSearchInLA(false);
                                                    setPanelOpen(false);
                                                } else {
                                                    void stopPlayback();
                                                }
                                            }}
                                        >
                                            <CloseIcon size={13} />
                                        </button>
                                    )}
                                </Tooltip>
                            )}
                        </div>
                    </>
                ) : (
                    <>
                        <div className="distra-ytm-host-meta">
                            {state.hostAvatarUrl && (
                                <img className="distra-ytm-host-avatar" src={state.hostAvatarUrl} alt="" />
                            )}
                            <span className="distra-ytm-host-label" title={`Listening along with ${state.hostName}`}>
                                With <strong>{state.hostName}</strong>
                            </span>
                            {statusText && (
                                <Tooltip text={matchTooltip ?? statusText}>
                                    {props => (
                                        <span
                                            {...props}
                                            className={classes("distra-ytm-status-tag", state.status === "error" && "distra-ytm-status-error")}
                                        >
                                            · {statusText}
                                        </span>
                                    )}
                                </Tooltip>
                            )}
                        </div>

                        <div className="distra-ytm-bar-actions">
                            {state.currentTrack?.videoId && (
                                <Tooltip text={isSongFavorited(state.currentTrack.videoId) ? "Remove from Favorites" : "Favorite current song"}>
                                    {props => (
                                        <button
                                            {...props}
                                            type="button"
                                            className={classes(
                                                "distra-ytm-icon-btn",
                                                "distra-ytm-star-btn",
                                                isSongFavorited(state.currentTrack!.videoId) && "distra-ytm-star-active"
                                            )}
                                            onClick={() => toggleFavoriteCurrentTrack()}
                                        >
                                            <StarIcon filled={isSongFavorited(state.currentTrack!.videoId)} size={13} />
                                        </button>
                                    )}
                                </Tooltip>
                            )}

                            <Tooltip text="Search YouTube Music">
                                {props => (
                                    <button
                                        {...props}
                                        type="button"
                                        className="distra-ytm-icon-btn"
                                        onClick={() => {
                                            setForceSearchInLA(true);
                                            setPanelOpen(true);
                                            setTimeout(() => inputRef.current?.focus(), 0);
                                        }}
                                    >
                                        <SearchIcon />
                                    </button>
                                )}
                            </Tooltip>

                            <Tooltip text="Re-sync to host">
                                {props => (
                                    <button
                                        {...props}
                                        type="button"
                                        className="distra-ytm-icon-btn"
                                        disabled={!state.resolved || state.hostTrack?.startMs == null}
                                        onClick={() => void resyncNow()}
                                    >
                                        <ResyncIcon />
                                    </button>
                                )}
                            </Tooltip>

                            <VolumeControl volume={state.volume} muted={state.muted} />

                            {state.resolved && (
                                <Tooltip text="Open on YouTube Music">
                                    {props => (
                                        <button
                                            {...props}
                                            type="button"
                                            className="distra-ytm-icon-btn"
                                            onClick={() => void openCurrentExternal()}
                                        >
                                            <OpenExternalIcon width={13} height={13} />
                                        </button>
                                    )}
                                </Tooltip>
                            )}

                            <Tooltip text="Stop Listening Along">
                                {props => (
                                    <button
                                        {...props}
                                        type="button"
                                        className="distra-ytm-icon-btn distra-ytm-stop-btn"
                                        onClick={() => void stopPlayback()}
                                    >
                                        <CloseIcon size={13} />
                                    </button>
                                )}
                            </Tooltip>
                        </div>
                    </>
                )}
            </div>

            {state.error && <div className="distra-ytm-error-box" title={state.error}>{state.error}</div>}

            {/* Standalone player controls ONLY when MusicControls is disabled */}
            {includeFallbackPlayer && isActive && state.currentTrack && (
                <div id="distra-ytm-fallback-player">
                    <div className="distra-ytm-info-row">
                        {state.currentTrack.coverUrl && (
                            <img
                                className="distra-ytm-cover"
                                src={state.currentTrack.coverUrl}
                                alt=""
                                onClick={() => openImageModal({ url: state.currentTrack!.coverUrl! })}
                            />
                        )}
                        <div className="distra-ytm-titles">
                            <span
                                className="distra-ytm-song-title"
                                role={state.currentTrack.videoId ? "link" : undefined}
                                onClick={() => void openCurrentExternal()}
                            >
                                {state.currentTrack.title}
                            </span>
                            <span className="distra-ytm-artist">{state.currentTrack.artist}</span>
                        </div>
                    </div>

                    <div className="distra-ytm-progress">
                        <div
                            className="distra-ytm-progress-track"
                            onClick={e => {
                                if (state.durationSec <= 0) return;
                                const rect = e.currentTarget.getBoundingClientRect();
                                const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                                void seekTo(pct * state.durationSec);
                            }}
                        >
                            <div
                                className="distra-ytm-progress-fill"
                                style={{
                                    width: `${state.durationSec > 0 ? Math.min(100, (state.positionSec / state.durationSec) * 100) : 0}%`,
                                }}
                            />
                        </div>
                        <div className="distra-ytm-progress-times">
                            <span>{formatTime(state.positionSec)}</span>
                            <span>{state.durationSec > 0 ? formatTime(state.durationSec) : "--:--"}</span>
                        </div>
                    </div>

                    <div className="distra-ytm-fallback-controls">
                        <button type="button" className="distra-ytm-icon-btn" onClick={() => void (isListenAlong ? resyncNow() : playPrev())}>
                            <PrevIcon />
                        </button>
                        <button type="button" className="distra-ytm-icon-btn" onClick={() => void togglePause()}>
                            {state.locallyPaused ? <PlayIcon size={16} /> : <PauseIcon size={16} />}
                        </button>
                        <button type="button" className="distra-ytm-icon-btn" onClick={() => void (isListenAlong ? resyncNow() : playNext())}>
                            <NextIcon />
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
