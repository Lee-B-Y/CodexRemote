import type {RemoteThread} from '../types/protocol';

export function promptTime(thread:Pick<RemoteThread,'lastPromptAt'>):number{
  return typeof thread.lastPromptAt==='number'&&Number.isFinite(thread.lastPromptAt)?thread.lastPromptAt:0;
}
export function comparePromptTime(a:RemoteThread,b:RemoteThread):number{
  return promptTime(b)-promptTime(a)||a.id.localeCompare(b.id);
}
