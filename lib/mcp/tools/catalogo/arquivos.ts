import { declararTools } from "./tipos";

export const TOOLS_ARQUIVOS = declararTools([{
  name: "crm_search_commercial_assets",
  category: "read",
  rotulo: "Consultar arquivos comerciais",
  explicacao: "Localiza arquivos aprovados pela empresa para anexar na conversa pelo envio normal de mensagem.",
  oQueToca: "Biblioteca de arquivos comerciais",
  risco: "seguro",
  // The library is configured deliberately by a manager, not added to default sales agents.
  pacotes: ["organizar"],
}]);
