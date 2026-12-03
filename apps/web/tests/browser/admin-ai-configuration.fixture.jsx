// Production Admin page and pricing form; all HTTP responses below are isolated browser fixtures, not live DB evidence.
import React from "react";
import {createRoot} from "react-dom/client";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {AdminAiConfigurationPage} from "../../src/features/admin/components/organisms/admin-ai-configuration-page";
import {AdminModelPriceForm} from "../../src/features/admin/components/organisms/admin-model-price-form";
import {setAppLocale} from "../../src/lib/locale";
import initial from "../../src/public/assets/mocks/admin-ai-configuration.json";
import overview from "../../src/public/assets/mocks/admin-model-pricing.json";
import responses from "../../src/public/assets/mocks/admin-ai-browser-responses.json";
setAppLocale("vi");
window.__submissions=[];window.__prices=[];let saved=structuredClone(initial);
window.fetch=async(url,options)=>{
 if(String(url).endsWith("/check"))return Response.json({ok:true,data:responses.connectionCheck});
 if(String(url).includes("model-pricing")){
  if(options?.method==="POST"){window.__prices.push(JSON.parse(options.body));return Response.json(responses.priceConflict,{status:409});}
  return Response.json({ok:true,data:overview});
 }
 if(options?.method==="PUT"){
  const input=JSON.parse(options.body);window.__submissions.push(input);
  saved={...saved,version:saved.version+1,connections:input.connections.map(({apiKey,...connection})=>({...connection,hasApiKey:true})),models:input.models,roles:input.roles};
 }
 return Response.json({ok:true,data:saved});
};
const client=new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}});
createRoot(document.getElementById("root")).render(<QueryClientProvider client={client}><AdminAiConfigurationPage/><AdminModelPriceForm/></QueryClientProvider>);
