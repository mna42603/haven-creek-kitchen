import {kitchen} from './server.js'
import {readFileSync} from 'node:fs'
import nodemailer from 'nodemailer'
process.umask(0o077)
const config=JSON.parse(readFileSync(process.env.KITCHEN_CONFIG,'utf8'))
if(!config.origin.startsWith('https://') || !config.database || !config.from)throw Error('Check kitchen settings')
const mail=nodemailer.createTransport({...config.smtp,requireTLS:true,tls:{rejectUnauthorized:true},disableFileAccess:true,disableUrlAccess:true})
await mail.verify()
kitchen({...config,send:(to,code)=>mail.sendMail({
  from:config.from,replyTo:config.replyTo,to,subject:'Your Farm Kitchen sign-in code',
  text:'Your Haven Creek Farm Kitchen PIN is '+code+'. It expires in 10 minutes and works once. Never share this code. If you did not request it, ignore this email.'
})}).listen(config.port||3080,process.env.KITCHEN_BIND || '127.0.0.1')
