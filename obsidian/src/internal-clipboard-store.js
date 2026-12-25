// @ts-check
import {EditError} from '../../src/engine.js';

/**
 * App-private clipboard for the explicitly selected internal-only text mode.
 * No system clipboard, Vault files, sync connectors or network are used.
 * @typedef {{text:string,heading?:string,block?:boolean,wholeDocument?:boolean}} BranchEntry
 * @typedef {{id:number,entry:BranchEntry,original:string}} PendingCut
 * @typedef {{serial:number,confirmed:(BranchEntry&{cutId?:number})|null,pending:PendingCut|null}} ClipboardState
 * @typedef {Pick<LockManager,'request'>} ClipboardLocks
 */
/** @returns {ClipboardState} */
const empty = () => ({serial:0,confirmed:null,pending:null});
const unavailable = () => new EditError('internalClipboardStorageFailed');
const uncertain = () => new EditError('internalClipboardRecoveryPending');

/**
 * @param {() => IDBFactory} openStore
 * @param {string} database
 * @param {() => ClipboardLocks | undefined} getLocks
 */
export function createInternalClipboardStore(openStore = () => window.indexedDB, database = 'treepad-obsidian-private-clipboard', getLocks = () => window.navigator?.locks) {
  /** @returns {Promise<IDBDatabase>} */
  async function open() {
    return new Promise((resolve, reject) => {
      /** @type {IDBOpenDBRequest} */
      let request;
      try { request = openStore().open(database, 1); }
      catch { reject(unavailable()); return; }
      request.onupgradeneeded = () => request.result.createObjectStore('clipboard');
      request.onerror = request.onblocked = () => reject(unavailable());
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
    });
  }

  /**
   * An acknowledged strict transaction, not an event from a put() request alone.
   * @template T
   * @param {((state:ClipboardState)=>T)} callback
   * @param {boolean} write
   * @returns {Promise<T>}
   */
  async function access(callback,write) {
    const db = await open();
    try {
      return await new Promise((resolve,reject) => {
        /** @type {IDBTransaction} */
        let tx;
        /** @type {T} */
        let result;
        /** @type {unknown} */
        let problem;
        try {
          tx = write ? db.transaction('clipboard','readwrite',{durability:'strict'}) : db.transaction('clipboard','readonly');
          if (write && tx.durability !== 'strict') { tx.abort(); throw unavailable(); }
          tx.oncomplete = () => resolve(result);
          tx.onabort = tx.onerror = () => reject(problem instanceof Error ? problem : unavailable());
          const store = tx.objectStore('clipboard'), request = store.get('slot');
          request.onsuccess = () => {
            try {
              const state = /** @type {ClipboardState | undefined} */ (request.result) ?? empty();
              result = callback(state);
              if(write) store.put(state,'slot');
            } catch(error) { problem=error;tx.abort(); }
          };
        } catch(error) { reject(error instanceof EditError ? error : unavailable()); }
      });
    } finally { db.close(); }
  }

  /** @template T @param {()=>Promise<T>} callback @returns {Promise<T>} */
  async function exclusive(callback) {
    // One live editor owns the prepare/edit/finalize interval across app windows.
    // A terminated renderer loses this lock, but its strict pending record remains.
    const locks=getLocks();
    if(!locks || typeof locks.request !== 'function')throw unavailable();
    try {
      return await locks.request(database,{mode:'exclusive',ifAvailable:true},async lock=>{
        if(!lock)throw new EditError('clipboardBusy');
        return callback();
      });
    } catch(error) { throw error instanceof EditError ? error : unavailable(); }
  }

  return {
    exclusive,
    read: (strict = false) => access(state=>{
      if(!strict)return state.confirmed;
      if(!state || !Number.isSafeInteger(state.serial) || state.serial<0)throw unavailable();
      if(state.pending!==null){
        if(!state.pending || state.pending.id!==state.serial)throw unavailable();
        throw uncertain();
      }
      if(state.confirmed===null)return null;
      if(typeof state.confirmed?.text!=='string')throw unavailable();
      return state.confirmed;
    },false),
    recovery: () => access(state=>state.pending,false),
    /** @param {BranchEntry} entry */
    copy: entry => exclusive(()=>access(state=>{ if(state.pending)throw uncertain(); state.confirmed=entry; },true)),
    /** @param {BranchEntry} entry @param {string} original */
    prepare(entry,original) {
      return access(state=>{
        if(state.pending)throw uncertain();
        if(!Number.isSafeInteger(state.serial+1))throw unavailable();
        const id = ++state.serial;
        state.pending={id,entry,original};
        return id;
      },true);
    },
    /** @param {number} id @param {boolean} applied */
    finish(id,applied) {
      return access(state=>{
        if(state.pending?.id!==id)throw uncertain();
        if(applied)state.confirmed={...state.pending.entry,cutId:id};
        state.pending=null;
      },true);
    },
    /** @param {number} id */
    recover(id) {
      return exclusive(()=>access(state=>{
        if(state.pending?.id!==id)throw uncertain();
        state.confirmed=state.pending.entry;
        state.pending=null;
      },true));
    }
  };
}
