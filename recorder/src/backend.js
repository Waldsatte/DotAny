// This tool's own commands. The family's are in @dotany/web/backend.js.
import { invoke } from '@dotany/web/backend.js';
import { Channel } from '@tauri-apps/api/core';

const channel = (hear) => {
  const ch = new Channel();
  ch.onmessage = hear;
  return ch;
};
export const openFile = (path) => invoke('open_file', { path });
export const listTakes = () => invoke('list_takes');
/** Takes put in the recycle bin; answers the paths of those that went. */
export const deleteTakes = (paths) => invoke('delete_takes', { paths });
/** Answers the take's new path; rejects with 'exists' or 'refused'. */
export const renameTake = (path, name) => invoke('rename_take', { path, name });
export const listMics = () => invoke('list_mics');
/** `onData` hears what can be recorded ({ programs, levels }) while setWatch says so; answers whether programs and the
 *  whole computer can be recorded on this system. */
export const watchSources = (onData) => invoke('watch_sources', { onData: channel(onData) });
export const setWatch = (on, hear, mic) => invoke('set_watch', { on, hear, mic });
/** The names and icons of programs, by their files. */
export const programs = (ids) => invoke('programs', { ids });
/** `lit`: [{ id, name }]. `onData` hears the new bars, the microphone's level and how far along, some thirty times a
 *  second. */
export const startRecording = (name, lit, mic, onData) =>
  invoke('start_recording', { name, lit, mic, onData: channel(onData) });
export const lightSources = (lit) => invoke('light_sources', { lit });
export const pauseRecording = (paused) => invoke('pause_recording', { paused });
/** Both answer the take's marks as they are kept: [{ at, note }]. */
export const addMark = (at) => invoke('add_mark', { at });
export const noteMark = (mark, note) => invoke('note_mark', { mark, note });
export const stopRecording = () => invoke('stop_recording');
export const saveFile = (path, fmt, quality) => invoke('save_file', { path, fmt, quality });
/** A take of the list by its path, or with none the open one. */
export const openInAudio = (path) => invoke('open_in_audio', { path: path ?? null });
/** Answers when the drag is over. */
export const dragTake = (path, picture, width, at) => invoke('drag_take', { path, picture, width, at });
