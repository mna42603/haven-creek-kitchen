import {kitchen} from './server.js'
import {appendFileSync, mkdirSync, readFileSync} from 'node:fs'
import {dirname} from 'node:path'
import nodemailer from 'nodemailer'

process.umask(0o077)
const config=JSON.parse(readFileSync(process.env.KITCHEN_CONFIG,'utf8'))
if(!config.origin?.startsWith('https://') || !config.database || !config.from) throw Error('Check kitchen settings')
const rev=process.env.KITCHEN_IMAGE_REV || 'dev'
console.log('kitchen-image-rev '+rev)
// Both stay off unless the private config sets them. Never invent a workerToken here.
console.log(config.captureDirectory ? 'kitchen-captures configured' : 'kitchen-captures off')
console.log(typeof config.workerToken==='string' && config.workerToken.length>=32 ? 'kitchen-worker configured' : 'kitchen-worker off')
const mail=createMail(config)
await mail.verify()
const port=config.port||3080
const server=kitchen({...config,send:(to,code)=>mail.sendMail({
  from:config.from,replyTo:config.replyTo,to,subject:'Your Farm Kitchen sign-in code',
  text:'Your Haven Creek Farm Kitchen PIN is '+code+'. It expires in 10 minutes and works once. Never share this code. If you did not request it, ignore this email.'
})})
server.on('error',()=>{console.error('kitchen-listen-failed');process.exit(1)})
server.listen(port,process.env.KITCHEN_BIND || '127.0.0.1',()=>{
  console.log('kitchen-listening '+server.address().port)
})
function shutdown(){
  server.close(()=>process.exit(0))
  setTimeout(()=>process.exit(0),2000).unref()
}
process.on('SIGTERM',shutdown)
process.on('SIGINT',shutdown)

// `smtp.transport: "log"` writes each message to a private file. It is for offline
// tests only. The NAS config must use a real SMTP account and must not set this.
function createMail(config){
  if(config.smtp?.transport==='log'){
    const file=config.smtp.file
    if(typeof file!=='string' || !file.startsWith('/')) throw Error('Log transport needs an absolute smtp.file')
    mkdirSync(dirname(file),{recursive:true,mode:0o700})
    console.log('kitchen-mail log')
    return {
      async verify(){},
      async sendMail({to,text}){
        appendFileSync(file,JSON.stringify({to,text})+'\n',{mode:0o600})
      }
    }
  }
  console.log('kitchen-mail smtp')
  return nodemailer.createTransport({...config.smtp,requireTLS:true,tls:{rejectUnauthorized:true},disableFileAccess:true,disableUrlAccess:true})
}
