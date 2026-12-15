import {lstatSync,readFileSync,realpathSync,unlinkSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {join} from 'node:path'

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export function captureCleanup(db,root){
  const sql=q=>db.prepare(q)
  // Deletion intent and private row removal commit together. A crash between
  // commit and unlink can leave only a known, inaccessible file to retry.
  db.exec(`CREATE TABLE IF NOT EXISTS capture_cleanup(
    id TEXT PRIMARY KEY, capture TEXT NOT NULL, sha256 TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS track_removed_original AFTER DELETE ON originals
      BEGIN INSERT OR IGNORE INTO capture_cleanup VALUES(OLD.id,OLD.capture,OLD.sha256); END;`)
  function removeFile(path,expected){
    const file=lstatSync(path,{throwIfNoEntry:false})
    if(!file)return
    if(!file.isFile()||file.nlink!==1||file.size>12*1024*1024)throw Error()
    if(createHash('sha256').update(readFileSync(path)).digest('hex')!==expected)throw Error()
    unlinkSync(path)
  }
  function sweep(capture=null){
    const pending=sql('SELECT * FROM capture_cleanup WHERE ? IS NULL OR capture=?').all(capture,capture)
    let failed=0
    for(const row of pending){
      try{
        if(!uuid.test(row.id)||sql('SELECT 1 FROM originals WHERE id=?').get(row.id)||
           !lstatSync(root).isDirectory()||realpathSync(root)!==root)throw Error()
        removeFile(join(root,row.id),row.sha256)
        removeFile(join(root,row.id+'.part'),row.sha256)
        sql('DELETE FROM capture_cleanup WHERE id=?').run(row.id)
      }catch{failed++}
    }
    if(failed)console.warn('Private capture cleanup pending. Check local file access and restart.')
    return failed
  }
  // Only process receipts. A UUID-shaped name by itself never proves ownership.
  sweep()
  return function remove(c,user,home,version,reply){
    db.exec('BEGIN IMMEDIATE')
    try{
      const row=sql(`DELETE FROM captures WHERE id=? AND owner=? AND home=? AND version=?
        AND EXISTS (SELECT 1 FROM members WHERE id=? AND home=? AND active=1)`)
        .run(c.id,user,home,version,user,home)
      if(!row.changes){
        db.exec('ROLLBACK')
        return reply(409)
      }
      for(const table of ['capture_grants','capture_jobs','originals','review_assignments','review_events','review_revisions']){
        if(sql("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
          sql('DELETE FROM '+table+' WHERE capture=?').run(c.id)
      }
      db.exec('COMMIT')
    }catch(err){db.exec('ROLLBACK');throw err}
    const cleanupPending=sweep(c.id)>0
    return reply(cleanupPending?202:200,{deleted:true,cleanupPending})
  }
}
