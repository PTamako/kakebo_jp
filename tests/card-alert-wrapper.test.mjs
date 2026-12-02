import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createSSRApp} from 'vue'
import {renderToString} from 'vue/server-renderer'
import {parse,compileScript} from 'vue/compiler-sfc'
import {creditCardAlertDefaults} from '../src/credit-card-alert-settings.js'

test('rendered management wrapper forwards settings, read errors and loading state to the actual editor slot',async()=>{
 const filename='OriginalCardManagementPanel.vue'
 const {descriptor}=parse(readFileSync(new URL('../src/'+filename,import.meta.url),'utf8'),{filename})
 // Compile and render the real wrapper. Only its leaf children are probes:
 // missing declared/forwarded props must fail independently of source spelling.
 const code=compileScript(descriptor,{id:'card-alert-wrapper-test',inlineTemplate:true}).content
  .replace(/from ["']vue["']/g,'from '+JSON.stringify(import.meta.resolve('vue')))
  .replace("import CardManagementControls from './CardManagementControls.vue'",'const CardManagementControls={render(){return null}}')
  .replace("import MobileCardEditorSheet from './MobileCardEditorSheet.vue'",`
   export let editorProps
   const MobileCardEditorSheet={inheritAttrs:false,props:['alertSettings','alertError','alertLoading'],
    setup(props){editorProps={...props};return ()=>null}}`)
 const wrapper=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
 for(const alertProps of [
  {alertSettings:null,alertError:'利用額通知を読み込めません。',alertLoading:false},
  {alertSettings:{name:'楽天カード',...creditCardAlertDefaults()},alertError:'',alertLoading:false},
  {alertSettings:null,alertError:'',alertLoading:true}
 ]){
  await renderToString(createSSRApp(wrapper.default,{...alertProps,mode:'edit',name:'楽天カード',
   onSave:()=>{},onDanger:()=>{}}))
  assert.deepEqual(wrapper.editorProps,alertProps)
 }
})
