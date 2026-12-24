import {kitchen} from './server.js'
import {pinMail} from './pin-mail.js'
import {createRustybeePinSms,rustybeeApiKey,rustybeeBaseUrl,rustybeeDeviceId} from './rustybee.js'
import {normalizeSmsCaps,resolveSmsAllowlist,smsEnabledFlag} from './pin-delivery.js'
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
console.log(config.enableReviews===true ? 'kitchen-reviews configured' : 'kitchen-reviews off')
console.log(config.enableReviews===true && config.enablePublication===true ? 'kitchen-publication configured' : 'kitchen-publication off')
const cloudVisionEnabled=config.cloudVision?.enabled===true || process.env.HCK_CLOUD_VISION_ENABLED==='1'
console.log(cloudVisionEnabled ? 'kitchen-cloud-vision configured' : 'kitchen-cloud-vision off')
console.log(config.identity?.sso?.enabled===true ? 'kitchen-sso configured' : 'kitchen-sso off')
console.log(config.identity?.sso?.enabled===true && config.identity?.display?.enabled===true ? 'kitchen-display configured' : 'kitchen-display off')
console.log(config.suite?.enabled===true ? 'kitchen-suite configured' : 'kitchen-suite off')
const mail=createMail(config)
await mail.verify()
const sms=createSms(config)
const port=config.port||3080
const cloudVisionDailyCap=Number.isSafeInteger(config.cloudVision?.dailyCap)?config.cloudVision.dailyCap:undefined
const cloudVisionMonthlyCap=Number.isSafeInteger(config.cloudVision?.monthlyCap)?config.cloudVision.monthlyCap:undefined
const server=kitchen({...config,cloudVisionEnabled,cloudVisionDailyCap,cloudVisionMonthlyCap,pinSms:sms.pinSms,smsEnabled:sms.enabled,smsAllowlist:sms.allowlist,smsCaps:sms.caps,send:(to,code)=>mail.sendMail({
  from:config.from,replyTo:config.replyTo,to,...pinMail(code)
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
function createSms(config){
  const enabled=smsEnabledFlag(config.sms?.enabled===true)
  if(!enabled){
    console.log('kitchen-sms off')
    return {enabled:false}
  }
  const sms=config.sms&&typeof config.sms==='object'&&!Array.isArray(config.sms)?config.sms:{}
  const baseUrl=rustybeeBaseUrl(sms.baseUrl||process.env.KITCHEN_SMS_BASE_URL)
  const apiKey=rustybeeApiKey(sms.apiKey||process.env.KITCHEN_SMS_API_KEY)
  const deviceId=sms.deviceId||process.env.KITCHEN_SMS_DEVICE_ID||undefined
  if(sms.provider&&sms.provider!=='rustybee')throw Error('Check kitchen settings')
  if(!baseUrl||!apiKey||(deviceId&&!rustybeeDeviceId(deviceId)))throw Error('Check kitchen settings')
  const allowlist=resolveSmsAllowlist(sms.allowlist)
  const caps=sms.caps===undefined?undefined:normalizeSmsCaps(sms.caps)
  if(allowlist===null||sms.caps!==undefined&&!caps)throw Error('Check kitchen settings')
  console.log('kitchen-sms configured')
  return {enabled:true,allowlist,caps,pinSms:createRustybeePinSms({baseUrl,apiKey,deviceId,timeoutMs:sms.timeoutMs})}
}
function createMail(config){
  if(config.smtp?.transport==='log'){
    const file=config.smtp.file
    if(typeof file!=='string' || !file.startsWith('/')) throw Error('Log transport needs an absolute smtp.file')
    mkdirSync(dirname(file),{recursive:true,mode:0o700})
    console.log('kitchen-mail log')
    return {
      async verify(){},
      async sendMail({to,subject,text,html}){
        appendFileSync(file,JSON.stringify({to,subject,text,html})+'\n',{mode:0o600})
      }
    }
  }
  console.log('kitchen-mail smtp')
  return nodemailer.createTransport({...config.smtp,requireTLS:true,tls:{rejectUnauthorized:true},disableFileAccess:true,disableUrlAccess:true})
}
