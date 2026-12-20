/**
 * Jora Phase 4 — Persistent Project Memory
 *
 * Keeps compact project state across API/process restarts without persisting
 * generated source files or secrets.
 */
import {createHash} from "node:crypto";
import {JsonStore} from "./json-store.js";
import {normalizeProjectState} from "./project-state-engine.js";

const legacyKeyOf=(value="")=>String(value??"").trim().toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"").slice(0,120);
const keyOf=(value="")=>{const raw=String(value??"").trim().toLowerCase();if(!raw)return "";const slug=legacyKeyOf(raw).slice(0,103)||"project";const digest=createHash("sha256").update(raw).digest("hex").slice(0,16);return `${digest}-${slug}`;};

export class PersistentProjectStateStore {
  constructor({store=new JsonStore({file:"./.jora/projects.json"}),maxRecords=500}={}) {
    this.store=store;
    this.maxRecords=Math.max(20,Number(maxRecords)||500);
  }

  async _read() {
    const db=await this.store.read({projects:{}});
    return {projects:db?.projects&&typeof db.projects==="object"?db.projects:{}};
  }

  async get(projectId) {
    const key=keyOf(projectId);
    if(!key) return undefined;
    const db=await this._read();
    const value=db.projects[key]??db.projects[legacyKeyOf(projectId)];
    return value?structuredClone(value):undefined;
  }

  async save(projectId,state) {
    const key=keyOf(projectId||state?.project);
    if(!key) return undefined;
    const normalized=normalizeProjectState(state);
    const record={projectId:key,updatedAt:new Date().toISOString(),state:normalized};
    await this.store.mutate({projects:{}},db=>{
      db.projects=db?.projects&&typeof db.projects==="object"?db.projects:{};
      db.projects[key]=record;
      const entries=Object.entries(db.projects).sort((a,b)=>String(a[1]?.updatedAt||"").localeCompare(String(b[1]?.updatedAt||"")));
      db.projects=Object.fromEntries(entries.slice(-this.maxRecords));
      return db;
    });
    return structuredClone(record);
  }

  async list({limit=50}={}) {
    if(!Number.isSafeInteger(limit)||limit<1||limit>500)throw new Error("limit must be an integer from 1 to 500");
    const db=await this._read();
    return Object.values(db.projects).sort((a,b)=>String(b?.updatedAt||"").localeCompare(String(a?.updatedAt||""))).slice(0,limit);
  }
}

export const projectStateKey=keyOf;
