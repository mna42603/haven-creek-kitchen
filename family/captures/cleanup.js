import {lstatSync,readFileSync,realpathSync,unlinkSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {join} from 'node:path'

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const max=12*1024*1024

// Regular files with a single link only. Symlinks, Windows junctions and
// hardlinks (nlink>1) are refused so cleanup never follows or splits them.
export function refuseUnsafeCaptureFile(file){
  return !file || file.isSymbolicLink() || !file.isFile() || file.nlink!==1 || file.size>max
}

function errorCode(err){
  return typeof err?.code==='string' && /^[A-Z][A-Z0-9_]*$/.test(err.code) ? err.code : 'UNKNOWN'
}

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
    if(refuseUnsafeCaptureFile(file))throw Error()
    if(createHash('sha256').update(readFileSync(path)).digest('hex')!==expected)throw Error()
    unlinkSync(path)
  }
  function sweep(capture=null){
    const pending=sql('SELECT * FROM capture_cleanup WHERE ? IS NULL OR capture=?').all(capture,capture)
    let failed=0
    const codes=[]
    for(const row of pending){
      try{
        if(!uuid.test(row.id)||sql('SELECT 1 FROM originals WHERE id=?').get(row.id)||
           !lstatSync(root).isDirectory()||realpathSync(root)!==root)throw Error()
        removeFile(join(root,row.id),row.sha256)
        removeFile(join(root,row.id+'.part'),row.sha256)
        sql('DELETE FROM capture_cleanup WHERE id=?').run(row.id)
      }catch(err){
        failed++
        const code=errorCode(err)
        if(!codes.includes(code))codes.push(code)
      }
    }
    if(failed)console.warn('Private capture cleanup pending. Check local file access and restart. '+codes.join(',')+' count='+failed)
    return failed
  }
  // Only process receipts. A UUID-shaped name by itself never proves ownership.
  sweep()
  return {sweep}
}
