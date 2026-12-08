import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {canonicalTurns} from './desktop-ipc-bridge.js';

/** Desktop recency is user interaction time; updated_at also includes agent activity. */
export class ThreadRecencyReader {
  private expiresAt=0;
  private values=new Map<string,number>();
  constructor(private readonly codexHome:string){}
  get(id:string):number{
    if(Date.now()>=this.expiresAt){
      this.expiresAt=Date.now()+2000;
      let db:DatabaseSync|undefined;
      try{
        const file=readdirSync(this.codexHome).filter(name=>/^state_\d+\.sqlite$/.test(name))
          .sort((a,b)=>Number(b.match(/\d+/)![0])-Number(a.match(/\d+/)![0]))[0];
        if(!file)return this.values.get(id)??0;
        db=new DatabaseSync(join(this.codexHome,file),{readOnly:true});
        const columns=new Set((db.prepare('PRAGMA table_info(threads)').all() as Array<{name:string}>).map(row=>row.name));
        const expression=columns.has('recency_at_ms')&&columns.has('recency_at')
          ? 'COALESCE(NULLIF(recency_at_ms,0),recency_at*1000,0)' : columns.has('recency_at')?'recency_at*1000':'0';
        const rows=db.prepare(`SELECT id, ${expression} AS at FROM threads ORDER BY at DESC LIMIT 10000`).all();
        this.values=new Map(rows.flatMap(row=>typeof row.id==='string'&&typeof row.at==='number'&&Number.isFinite(row.at)?[[row.id,row.at] as const]:[]));
      }catch{ /* Missing/locked/incompatible Desktop metadata must not block the Bridge. */ }
      finally{db?.close();}
    }
    return this.values.get(id)??0;
  }
}

function time(value:unknown):number{
  if(typeof value==='number'&&Number.isFinite(value)&&value>0)return value<10_000_000_000?value*1000:value;
  if(typeof value==='string'){const parsed=Date.parse(value);if(Number.isFinite(parsed))return parsed;}
  return 0;
}
export function latestPromptAt(thread:Record<string,unknown>):number{
  let latest=time(thread.lastPromptAt);
  for(const value of canonicalTurns(thread)){
    if(!value||typeof value!=='object')continue;
    const turn=value as Record<string,unknown>;
    for(const value of Array.isArray(turn.items)?turn.items:[]){
      if(!value||typeof value!=='object')continue;
      const item=value as Record<string,unknown>;
      if(item.type!=='userMessage'&&!(item.type==='steeringUserMessage'&&(item.status==='accepted'||item.steerAcknowledged===true)))continue;
      const restore=item.restoreMessage&&typeof item.restoreMessage==='object'?item.restoreMessage as Record<string,unknown>:{};
      latest=Math.max(latest,time(item.createdAt??item.created_at??item.timestamp??restore.createdAt)||time(turn.startedAt??turn.turnStartedAtMs??turn.startedAtMs));
    }
  }
  return latest;
}
