/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { isPluginEnabled } from "@api/PluginManager";
import { migratePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { registerMusicControlsPanelAddon, unregisterMusicControlsPanelAddon } from "@equicordplugins/musicControls";
import { EquicordDevs } from "@utils/constants";
import definePlugin from "@utils/types";
import { Activity, User } from "@vencord/discord-types";
import { Menu, React, UserStore } from "@webpack/common";

import { ListenAlongCardButton, YouTubeMusicDock } from "./components";
import { setMirrorRpcListener, settings } from "./settings";
import {
    getListeningActivity,
    getYtmState,
    isListeningActivity,
    loadFavorites,
    refreshRpcMirror,
    registerMusicControlsBridge,
    startListeningAlong,
    stopPlayback,
    unregisterMusicControlsBridge,
} from "./store";

const PANEL_ADDON_ID = "distra-youtube-music";

migratePluginSettings("YouTubeMusic", "FreeListenAlong");

const userContextMenuPatch: NavContextMenuPatchCallback = (children, { user }: { user?: User; }) => {
    if (!user?.id || user.id === UserStore.getCurrentUser()?.id) return;

    const state = getYtmState();
    const isHost = state.mode === "listen-along" && state.hostUserId === user.id;
    const activity = getListeningActivity(user.id);
    if (!isHost && !activity) return;

    children.push(
        <Menu.MenuGroup>
            <Menu.MenuItem
                id="distra-ytm-listen-along"
                label={isHost ? "Stop Listening Along" : `Listen Along (${activity?.name || "Music"})`}
                color={isHost ? "danger" : undefined}
                action={() => {
                    if (isHost) void stopPlayback();
                    else void startListeningAlong(user.id, activity);
                }}
            />
        </Menu.MenuGroup>
    );
};

function MusicControlsDockAddon() {
    return <YouTubeMusicDock includeFallbackPlayer={false} />;
}

export default definePlugin({
    name: "YouTubeMusic",
    description: "In-client YouTube Music player with search, queue, playlists, synced MusicControls & lyrics, Rich Presence, and Free Listen Along for any user's Spotify or Music RPC.",
    authors: [EquicordDevs.mmeta],
    tags: ["Media", "Activity"],
    searchTerms: ["youtube music", "ytm", "spotify", "listen along", "music", "queue", "playlist", "lyrics", "rpc", "player"],
    settings,

    contextMenus: {
        "user-context": userContextMenuPatch,
    },

    patches: [
        // 1. Spotify activity card:
        //    - Full Profile Modal (MODAL_V2): replace Premium-only Listen Along button inline next to Play on Spotify
        //    - Profile Popout: keep the clean full-width Listen Along button at the bottom
        {
            find: /\.USER_PROFILE_LIVE_ACTIVITY_CARD.+action:"OPEN_SPOTIFY_ARTIST"/,
            replacement: [
                {
                    match: /(function \i\((\i)\)\{let\{user:(\i),activity:(\i),onAction:\i\}=\2.{0,600}?===\i\.\i\.MODAL_V2\?\(0,(\i)\.jsxs\)\(\i\.Fragment,\{children:\[)\(0,\5\.jsx\)\(\i\.\i,\{text:\i\.tooltip,children:\(0,\5\.jsx\)\(\i\.\i,\{text:\i\.label\?\?\i\.intl\.string\(\i\.t\.\i\),onClick:\i,disabled:\i\.disabled,loading:\i\.loading\}\)\}\)/,
                    replace: "$1$self.renderModalListenButton($3,$4)",
                },
                {
                    match: /function (\i)\(\)\{return (\i)\.id===(\i)\.id\?null:\(0,(\i)\.jsx\)\("div",\{className:(\i\.\i),children:\(0,\4\.jsx\)\((\i),\{user:\2,activity:(\i),onAction:(\i)\}\)\}\)\}/,
                    replace: "function $1(__dlaModal){return $2.id===$3.id?null:__dlaModal?(0,$4.jsx)(\"div\",{className:$5,children:(0,$4.jsx)($6,{user:$2,activity:$7,onAction:$8})}):(0,$4.jsxs)(\"div\",{className:\"distra-ytm-spotify-footer\",children:[(0,$4.jsx)(\"div\",{className:$5,children:(0,$4.jsx)($6,{user:$2,activity:$7,onAction:$8})}),$self.renderSpotifyCardButton($2,$7)]})}",
                },
                {
                    match: /(\i===\i\.\i\.MODAL_V2&&\i)\(\)/,
                    replace: "$1(!0)",
                },
            ],
        },
        // 2. Non-Spotify Music Listening RPC cards (Apple Music, Tidal, Last.fm, Navidrome, YT Music, etc.)
        {
            find: ".USER_PROFILE_ACTIVITY_BUTTONS),",
            replacement: [
                {
                    match: /(function \i\((\i)\)\{let\{user:(\i),activity:(\i),onAction:\i,onClose:\i,application:\i,containerClassName:(\i)\}=\2)/,
                    replace: "$1,__dlaUser=$3,__dlaAct=$4",
                },
                {
                    match: /return null==(\i)\?null:\(0,(\i)\.jsx\)\("div",\{className:(\i),children:\1\}\)/,
                    replace: "return $self.renderActivityButtons(__dlaUser,__dlaAct,$3,$1)",
                },
            ],
        },
        // 3. Fallback AccountPanel wrapper ONLY when MusicControls is disabled
        {
            find: "#{intl::USER_PROFILE_ACCOUNT_POPOUT_BUTTON_A11Y_LABEL}",
            predicate: () => !isPluginEnabled("MusicControls"),
            replacement: {
                match: /(?<=\i\.jsxs?\)\()(\i),{(?=[^}]*?userTag:\i,occluded:)/,
                replace: "$self.PanelWrapper,{VencordOriginal:$1,",
            },
        },
    ],

    renderModalListenButton(user: User, activity: Activity) {
        return (
            <ErrorBoundary noop>
                <ListenAlongCardButton user={user} activity={activity} modal />
            </ErrorBoundary>
        );
    },

    renderSpotifyCardButton(user: User, activity: Activity) {
        return (
            <ErrorBoundary noop>
                <ListenAlongCardButton user={user} activity={activity} />
            </ErrorBoundary>
        );
    },

    renderActivityButtons(user: User, activity: Activity, containerClassName: string | undefined, original: React.ReactNode) {
        const showOurs = settings.store.showOnOtherMusicRpcs
            && user?.id !== UserStore.getCurrentUser()?.id
            && isListeningActivity(activity);

        if (!showOurs) {
            return original == null ? null : <div className={containerClassName}>{original}</div>;
        }

        const btn = (
            <ErrorBoundary noop>
                <ListenAlongCardButton user={user} activity={activity} />
            </ErrorBoundary>
        );

        if (original == null) {
            return <div className={containerClassName}>{btn}</div>;
        }

        return (
            <div className={containerClassName}>
                <div className="distra-ytm-activity-stack">
                    {original}
                    {btn}
                </div>
            </div>
        );
    },

    PanelWrapper({ VencordOriginal, ...props }: { VencordOriginal: React.ComponentType<any>; [key: string]: any; }) {
        return (
            <>
                <ErrorBoundary noop>
                    <YouTubeMusicDock includeFallbackPlayer />
                </ErrorBoundary>
                <VencordOriginal {...props} />
            </>
        );
    },

    start() {
        setMirrorRpcListener(refreshRpcMirror);
        registerMusicControlsBridge();
        registerMusicControlsPanelAddon(PANEL_ADDON_ID, MusicControlsDockAddon);
        void loadFavorites();
    },

    stop() {
        setMirrorRpcListener(null);
        unregisterMusicControlsPanelAddon(PANEL_ADDON_ID);
        unregisterMusicControlsBridge();
        void stopPlayback();
    },
});
