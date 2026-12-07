import { createClient } from "npm:@supabase/supabase-js@2.57.2";

// Only verified household members can request a Sandbox Link token or transaction sync.
// Tokens, secrets, and account identifiers never leave this Edge Function.
const origins = new Set(["https://household-budget-web-vvza.onrender.com", "http://localhost:3000"]);
const secret = (key: string) => Deno.env.get(key)?.trim() || "";
const configured = () => Boolean(secret("PLAID_CLIENT_ID") && secret("PLAID_SECRET") && secret("PLAID_ENV") === "sandbox");
function reply(value: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(value), { status, headers: {
    "Content-Type": "application/json", "Cache-Control": "no-store", "Vary": "Origin",
    "Access-Control-Allow-Origin": origin && origins.has(origin) ? origin : "https://household-budget-web-vvza.onrender.com",
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  } });
}
async function plaid(endpoint: string, payload: Record<string, unknown>) {
  if (!configured()) throw Error("Plaid Sandbox credentials have not been configured correctly");
  const r = await fetch("https://sandbox.plaid.com" + endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Plaid-Version": "2020-09-14" },
    body: JSON.stringify({client_id: secret("PLAID_CLIENT_ID"),secret: secret("PLAID_SECRET"),...payload}),
    signal: AbortSignal.timeout(26000),
  });
  const data = await r.json();
  if (!r.ok) throw Error("Plaid Sandbox: " + String(data?.error_code || "REQUEST_FAILED").slice(0, 70));
  return data;
}
function category(primary: unknown, detailed: unknown) {
  const p=String(primary || ""), d=String(detailed || "");
  if(p==="FOOD_AND_DRINK") return d.includes("RESTAURANT") || d.includes("FAST_FOOD") ? "Restaurants & Takeout" : "Groceries";
  if(p==="GENERAL_MERCHANDISE" || p==="HOME_IMPROVEMENT") return "Shopping";
  if(p==="TRANSPORTATION") return d.includes("GAS") ? "Gas & Fuel" : "Transportation";
  if(p==="TRAVEL") return "Travel";
  if(p==="ENTERTAINMENT") return "Entertainment";
  if(p==="RENT_AND_UTILITIES") return "Utilities";
  if(p==="LOAN_PAYMENTS") return "Other Debt Payments";
  if(p==="MEDICAL") return "Health & Medical";
  if(p==="PERSONAL_CARE") return "Personal Care";
  return "Uncategorized";
}
Deno.serve(async req => {
  const origin=req.headers.get("origin");
  if(origin && !origins.has(origin)) return reply({error:"Origin not permitted"},403,origin);
  if(req.method==="OPTIONS") return reply({},200,origin);
  if(req.method!=="POST") return reply({error:"POST required"},405,origin);
  const base=secret("SUPABASE_URL"),serviceKey=secret("SUPABASE_SERVICE_ROLE_KEY");
  if(!base||!serviceKey) return reply({error:"Service not configured"},503,origin);
  const jwt=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");
  if(!jwt) return reply({error:"Sign in required"},401,origin);
  const db=createClient(base,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:identity,error:authError}=await db.auth.getUser(jwt);
  if(authError||!identity?.user) return reply({error:"Invalid session"},401,origin);
  const {data:member,error:memberError}=await db.from("household_members").select("household_id")
    .eq("user_id",identity.user.id).limit(1).maybeSingle();
  if(memberError||!member?.household_id) return reply({error:"Household access required"},403,origin);
  const householdId=member.household_id;
  const body=await req.json().catch(()=>({}));
  const action=typeof body?.action==="string"?body.action:"";
  try {
    if(action==="status"){
      const {data,error}=await db.from("bank_plaid_items").select("id,institution_name,last_synced_at,created_at")
        .eq("household_id",householdId).order("created_at",{ascending:false});
      if(error) throw Error("Could not load connected banks");
      return reply({sandbox:true,configured:configured(),connected:data||[]},200,origin);
    }
    if(!configured()) return reply({error:"Sandbox secrets are missing. Check PLAID_CLIENT_ID, PLAID_SECRET, PLAID_ENV."},503,origin);
    if(action==="link_token"){
      const info=await plaid("/link/token/create", {
        user:{client_user_id:identity.user.id},
        client_name:"Household Budget Sandbox",
        products:["transactions"],
        transactions:{days_requested:90},
        country_codes:["US"],
        language:"en",
      });
      return reply({link_token:info.link_token,sandbox:true},200,origin);
    }
    if(action==="exchange"){
      const token=body?.public_token;
      if(typeof token!=="string"||token.length<10||token.length>500)
        return reply({error:"Invalid Plaid Link result"},400,origin);
      const exchanged=await plaid("/item/public_token/exchange",{public_token:token});
      if(typeof exchanged?.access_token!=="string"||typeof exchanged?.item_id!=="string")
        throw Error("Plaid exchange returned no access token");
      const label=typeof body?.institution_name==="string"
        ?body.institution_name.replace(/[\x00-\x1f]/g,"").slice(0,80)
        :"Sandbox test bank";
      const {error}=await db.from("bank_plaid_items").insert({
        household_id:householdId,linked_by:identity.user.id,plaid_item_id:exchanged.item_id,
        access_token:exchanged.access_token,institution_name:label||"Sandbox test bank"
      });
      if(error) throw Error("Could not securely store linked Sandbox item");
      return reply({linked:true,sandbox:true},200,origin);
    }
    if(action==="sync"){
      const {data:items,error:itemsError}=await db.from("bank_plaid_items").select("id,access_token,cursor")
        .eq("household_id",householdId);
      if(itemsError) throw Error("Unable to load linked Sandbox accounts");
      let imported=0;
      for(const item of items||[]){
        let cursor=item.cursor||null,added:Record<string,unknown>[]=[],modified:Record<string,unknown>[]=[],removed:{transaction_id:string}[]=[];
        let finished=false;
        for(let page=0;page<20;page++){
          const data=await plaid("/transactions/sync",{access_token:item.access_token,cursor,count:500});
          added=added.concat(data.added||[]);
          modified=modified.concat(data.modified||[]);
          removed=removed.concat(data.removed||[]);
          cursor=data.next_cursor||null;
          if(!data.has_more){finished=true;break}
        }
        if(!finished) throw Error("Too many pages returned for sync");
        const byId=new Map<string,Record<string,unknown>>();
        for(const t of added.concat(modified)) if(typeof t.transaction_id==="string") byId.set(t.transaction_id,t);
        const newRows=Array.from(byId.values()).filter(t=>
          typeof t.date==="string"&&/^\d{4}-\d\d-\d\d$/.test(t.date)&&
          typeof t.amount==="number"&&Number.isFinite(t.amount)&&Math.abs(t.amount)<=1000000
        ).map(t=>({
          item_ref:item.id,household_id:householdId,plaid_transaction_id:t.transaction_id,
          account_id:typeof t.account_id==="string"?t.account_id:null,
          posted_date:t.date,merchant_name:String(t.merchant_name||t.name||"Bank transaction").slice(0,120),
          amount:t.amount,is_pending:t.pending===true,is_removed:false,
          plaid_category:category((t.personal_finance_category as Record<string,unknown>|undefined)?.primary,
            (t.personal_finance_category as Record<string,unknown>|undefined)?.detailed),
          updated_at:new Date().toISOString()
        }));
        for(let i=0;i<newRows.length;i+=200){
          const {error}=await db.from("bank_plaid_transactions")
            .upsert(newRows.slice(i,i+200),{onConflict:"item_ref,plaid_transaction_id"});
          if(error) throw Error("Could not save bank transaction batch");
        }
        for(const change of removed){
          if(!change.transaction_id) continue;
          const {error}=await db.from("bank_plaid_transactions")
            .update({is_removed:true,updated_at:new Date().toISOString()})
            .eq("item_ref",item.id).eq("plaid_transaction_id",change.transaction_id);
          if(error) throw Error("Could not save a removed transaction");
        }
        const {error:cursorError}=await db.from("bank_plaid_items")
          .update({cursor,last_synced_at:new Date().toISOString(),updated_at:new Date().toISOString()})
          .eq("id",item.id).eq("household_id",householdId);
        if(cursorError) throw Error("Could not save Plaid sync position");
        imported+=newRows.length;
      }
      const {data:pending,error:pendingError}=await db.from("bank_plaid_transactions")
        .select("item_ref,plaid_transaction_id,posted_date,merchant_name,amount,plaid_category")
        .eq("household_id",householdId).eq("is_pending",false).eq("is_removed",false)
        .gt("amount",0).order("posted_date",{ascending:false}).limit(500);
      if(pendingError) throw Error("Could not load staged bank transactions");
      return reply({sandbox:true,synced:imported,transactions:(pending||[]).map(tx=>({
        key:"plaid:"+tx.item_ref+":"+tx.plaid_transaction_id,
        date:tx.posted_date,name:tx.merchant_name,amount:tx.amount,
        category:tx.plaid_category||"Uncategorized",source:"Plaid Sandbox"
      }))},200,origin);
    }
    return reply({error:"Invalid bank action"},400,origin);
  }catch(error){
    // Never expose tokens, account IDs, API payloads, or SQL details.
    const reason=String((error as Error).message||"Bank request failed").slice(0,180);
    return reply({error:reason},400,origin);
  }
});