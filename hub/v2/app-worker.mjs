// Independent V2 application candidate. No import of legacy Worker/index.js,
// management handlers, or migration files. The public game is static only.
import hub from "./worker.mjs";
import assets from "./ui.generated.mjs";
import { createAag2UiResponder } from "../../shared/aag2-ui-static.mjs";
import { publicGame } from "../../worker/game.mjs";

const refuse=(status)=>new Response(null,{status,headers:{
  "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff",
  "Referrer-Policy":"no-referrer", "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'",
}});
export default {
  async fetch(req,env,ctx){
    const url=new URL(req.url);
    if(url.protocol!=="https:")return refuse(403);
    const game=publicGame(url.pathname,req.method);
    if(game)return game;
    let respond;
    try {respond=createAag2UiResponder({adminBase:env.ADMIN_PATH||"/console",...assets});}
    catch {return refuse(503);}
    const staticResponse=respond(req);
    if(staticResponse)return staticResponse;
    // The candidate Hub checks exact V2 and authentication routes. No call
    // to the 0.x approval endpoints and no fallthrough to a legacy Worker.
    return hub.fetch(req,env,ctx);
  },
  scheduled(event,env,ctx){return hub.scheduled(event,env,ctx);},
};
