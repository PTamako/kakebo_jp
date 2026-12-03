<script setup>
import MobileChoiceSheet from './MobileChoiceSheet.vue'

// Single card-usage form for both family members. The parent supplies only
// its authenticated card choices, month, and computed utilization value.
defineProps({
 card:{type:String,default:''},
 showCard:{type:Boolean,default:true},
 month:{type:String,default:''},
 amount:{type:String,default:'—'},
 cardOptions:{type:Array,default:()=>[]}
})
const emit=defineEmits(['update:card','update:month'])
</script>

<template>
 <div class="finance-inputs card-billing-fields card-usage-summary" role="group" aria-label="カード別利用額の確認">
  <label v-if="showCard" class="card-usage-summary-field card-usage-summary-card">
   <span>カード</span>
   <MobileChoiceSheet :model-value="card" label="カード名" :options="cardOptions"
    @update:model-value="emit('update:card',$event)"/>
  </label>
  <label class="card-usage-summary-field card-usage-summary-month">
   <span>締め月</span>
   <input class="card-closing-month" type="month" :value="month" aria-label="締め月"
    @input="emit('update:month',$event.target.value)"/>
  </label>
  <label class="card-usage-summary-field card-usage-summary-amount">
   <span>利用額</span>
   <output class="card-usage-total" aria-live="polite">{{amount}}</output>
  </label>
 </div>
</template>

<style scoped>
.card-usage-summary{
 display:grid;
 grid-template-columns:repeat(2,minmax(0,1fr));
 align-items:end;
 gap:10px;
 width:100%;
 min-width:0;
}
.card-usage-summary-field,
.card-usage-summary .card-usage-summary-field{
 display:flex;
 flex-direction:column;
 justify-content:flex-end;
 gap:6px;
 min-width:0;
 max-width:100%;
 margin:0;
 color:var(--muted);
 font-size:12px;
 font-weight:500;
 line-height:1.3;
}
.card-usage-summary-card{grid-column:1/-1}
/* iOS month inputs have an intrinsic minimum that can paint over the
   neighboring usage field. The original card layout clipped it to its own
   grid column; restore that behavior for both identities. */
.card-usage-summary-month{
 min-width:0;
 max-width:100%;
 overflow:hidden;
}
.card-usage-summary-amount{min-width:0;max-width:100%}
.card-usage-summary-month input,
.card-usage-summary-amount output{
 display:flex;
 align-items:center;
 box-sizing:border-box;
 width:100%;
 min-width:0;
 height:44px!important;
 min-height:44px!important;
 max-height:44px!important;
 margin:0;
 padding:0 8px;
 border:1px solid var(--line);
 border-radius:8px;
 background:var(--card);
 color:var(--ink);
 font-size:16px!important;
 font-family:inherit;
 line-height:normal;
 font-variant-numeric:tabular-nums;
}
.card-usage-summary-month input{
 display:inline-flex!important;
 align-items:center;
 -webkit-appearance:none;
 appearance:none;
 width:100%!important;
 min-width:0!important;
 max-width:100%!important;
 padding:0 8px!important;
 overflow:hidden;
}
.card-usage-summary-month input::-webkit-date-and-time-value{
 display:inline-flex!important;
 align-items:center!important;
 min-width:0;
 max-width:100%;
 margin:0;
 padding:0;
 text-align:left;
}
.card-usage-summary-month input::-webkit-datetime-edit,
.card-usage-summary-month input::-webkit-datetime-edit-fields-wrapper{
 display:inline-flex;
 align-items:center;
 min-width:0;
 padding:0;
}
.card-usage-summary-month input::-webkit-calendar-picker-indicator{
 flex:none;
 max-width:16px;
 margin:0;
 padding:0;
}
/* Preserve the global iPhone native month control alignment rules. */
.card-usage-summary-amount output{
 font-weight:700;
 overflow:hidden;
 white-space:nowrap;
 text-overflow:ellipsis;
}
</style>
