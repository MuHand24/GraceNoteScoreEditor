// The UI's only way to data: the Apps Script backend when configured, otherwise this device (IndexedDB).
import { createRemoteStore } from './remote.js';
import { createLocalStore } from './local.js';
export { StoreError } from './errors.js';

/** `deps` ({ fetch, storage, db }) replace the browser objects in tests. */
export function createStore(config, deps = {}) {
  return config?.apiUrl && config?.clientId ? createRemoteStore(config, deps) : createLocalStore(deps);
}
