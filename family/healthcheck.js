import {readFileSync} from 'node:fs'
import {request} from 'node:http'

const config=JSON.parse(readFileSync(process.env.KITCHEN_CONFIG,'utf8'))
const port=Number(config.port||3080)
const host=new URL(config.origin).host
const req=request({hostname:'127.0.0.1',port,path:'/health',method:'GET',headers:{Host:host},timeout:4000},res=>{
  res.resume()
  res.on('end',()=>process.exit(res.statusCode===200?0:1))
})
req.on('error',()=>process.exit(1))
req.on('timeout',()=>{req.destroy();process.exit(1)})
req.end()
