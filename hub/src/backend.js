// DotAny's own commands. The family's are in @dotany/web/backend.js.
import { invoke } from '@dotany/web/backend.js';

export const tools = () => invoke('hub_tools');
export const recents = () => invoke('hub_recents');
export const forget = (path) => invoke('hub_forget', { path });
export const clear = () => invoke('hub_clear');
export const open = (path, tool) => invoke('hub_open', { path, tool: tool || '' });
export const make = (tool, ext) => invoke('hub_new', { tool, ext: ext || '' });
// the pointer is on something this tool opens: DotAny has it ready beforehand (tabs, Windows)
export const warm = (tool) => invoke('hub_warm', { tool });
export const pick = (label, many) => invoke('hub_pick', { label, many });
export const files = (paths) => invoke('hub_files', { paths });
export const targets = (files) => invoke('convert_targets', { files });
export const estimate = (files, target, o) => invoke('convert_estimate', { files, target, ...o });
export const convert = (files, target, o) => invoke('convert_run', { files, target, ...o });
export const autostart = (on) => (on == null ? invoke('autostart_get') : invoke('autostart_set', { on }));
export const shellMenu = (on, label) =>
  on == null ? invoke('shell_menu_get') : invoke('shell_menu_set', { on, label });
export const defaultApps = () => invoke('default_apps');
// the Mac: these kinds are opened by DotAny from now on (on), or by what opened them before; answers what the system says
export const defaultSet = (exts, on) => invoke('default_set', { exts, on });
// one tool's own page in Windows' Default apps (by key), or the whole list; it answers with the link it opened
export const openDefaultApps = (tool) => invoke('open_default_apps', { tool: tool || null });
// the Microsoft Store's DotAny beside one from the website: that one's folder while it is to be asked about (or null),
// and the answer (true once it is uninstalled)
export const otherCopy = () => invoke('other_copy');
export const otherCopyAnswer = (remove) => invoke('other_copy_answer', { remove });
// Send on the Contact page: 'sent', or why not ('offline', 'many', 'later', 'long', 'refused'); and the text a press
// could not send, kept until it is
export const feedback = (text, lang) => invoke('send_feedback', { text, lang });
export const feedbackDraft = () => invoke('feedback_draft');
export const waiting = (ready) => invoke('convert_waiting', { ready });
// Check for Updates and Install (src-tauri/src/update.rs): the state, a check, and getting the latest installer
// (for one tool not installed yet, or none for Update); the state also comes as the 'update' event
export const updateStatus = () => invoke('update_status');
export const updateCheck = () => invoke('update_check');
export const updateGet = (tool) => invoke('update_get', { tool: tool || null });
// the new version downloaded and checked by itself (state 'ready') goes in; and whether a newer
// version is downloaded by itself (Auto-download updates)
export const updateInstall = () => invoke('update_install');
// Windows' notification area (src-tauri/src/tray.rs): its words in the person's language, and the main window put
// there by its close button (false when it can't be: then the window closes as before)
export const trayWords = (words) => invoke('hub_tray_words', { words });
export const toTray = () => invoke('hub_to_tray');
/** Once per version, while an update is ready: the system's notification, in these words. */
export const updateNotify = (title, body) => invoke('update_notify', { title, body });
// files open as tabs in DotAny's window (Windows)
export const tabs = (on) => (on == null ? invoke('tabs_get') : invoke('tabs_set', { on }));
export const autoDownload = (on) => (on == null ? invoke('auto_download_get') : invoke('auto_download_set', { on }));
// Notices (src-tauri/src/notice.rs): the list as kept, with what this person did (fetched again in the background when
// `fetch`; that list comes as the 'notices' event); an emoji pressed or taken back, an option picked, the newest seen
export const notices = (fetch) => invoke('notice_list', { fetch });
export const noticeReact = (id, emoji, on) => invoke('notice_react', { id, emoji, on });
export const noticeVote = (id, option) => invoke('notice_vote', { id, option });
export const noticeSeen = (id) => invoke('notice_seen', { id });
