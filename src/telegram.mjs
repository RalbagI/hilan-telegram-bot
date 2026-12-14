export class Telegram {
  constructor(token,fetcher=fetch){
    if(!/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(token))throw Error('Invalid Telegram bot token');
    this.base='https://api.telegram.org/bot'+token+'/';
    this.fetcher=fetcher;
  }
  async call(method,args={},ms=12000){
    const r=await this.fetcher(this.base+method,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(ms)});
    const j=await r.json();
    if(!r.ok||!j.ok)throw Error('Telegram request failed');
    return j.result;
  }
  send(chat,text,reply_markup){return this.call('sendMessage',{chat_id:chat,text,...(reply_markup?{reply_markup}:{})});}
  async document(chat,name,content){
    const form=new FormData();
    form.set('chat_id',String(chat));
    form.set('document',new Blob([content],{type:'application/pdf'}),name);
    const r=await this.fetcher(this.base+'sendDocument',{method:'POST',redirect:'error',body:form,signal:AbortSignal.timeout(30000)});
    const j=await r.json();
    if(!r.ok||!j.ok)throw Error('Telegram document outcome unknown');
    return j.result;
  }
  ack(id){return this.call('answerCallbackQuery',{callback_query_id:id});}
  updates(offset){return this.call('getUpdates',{offset,timeout:25,allowed_updates:['message','callback_query']},32000);}
}
