"use client";

import { useT } from "@/hooks/i18n/useT";

export function MoneyHelp({ id, invalid }: { id: string; invalid: boolean }) {
  const t = useT();
  return invalid
    ? <p role="alert" id={id} className="text-xs text-error-fg">{t("Confira o valor. Use até duas casas decimais.")}</p>
    : <p id={id} className="text-xs text-text-muted">{t("Por exemplo: 42000, 42.000 ou 42,000. Use até duas casas decimais.")}</p>;
}
