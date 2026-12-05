/** Estados persistidos son claves técnicas; solo se traduce su presentación. */
export function rotuloDaExecucao(status: string, t: (text: string) => string): string {
  switch (status) {
    case "pending": return t("Pendente");
    case "running": return t("Em andamento");
    case "completed": return t("Concluída");
    case "failed": return t("Falhou");
    case "aborted": return t("Cancelada");
    case "timeout": return t("Expirado");
    default: return t("Erro desconhecido");
  }
}
