"use client";

import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { mediaSrc } from "@/components/inbox/media/media-utils";
import { useT } from "@/hooks/i18n/useT";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { localOrderDate } from "./order-ui";
import { useOrderMessages } from "./use-orders";

export function OrderMessagePicker({ organizationId, conversationId, kind, value, onChange, required, disabled }: {
  organizationId: string;
  conversationId: string;
  kind: "receipt" | "delivery";
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  disabled?: boolean;
}) {
  const t = useT();
  const locale = tagDeIdioma(useIdioma());
  const id = useId();
  const query = useOrderMessages(organizationId, conversationId, true);
  const messages = (query.data?.messages ?? []).filter((message) => kind === "receipt"
    ? message.type === "image" || message.type === "document"
    : message.type === "text" || message.type === "location");
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{kind === "receipt" ? t("Comprovante recebido no chat") : t("Mensagem com os dados de entrega")}</Label>
      {query.isPending ? <p className="text-sm text-text-muted" role="status">{t("Carregando mensagens…")}</p> : query.isError ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-error-fg">{t("Não foi possível carregar as mensagens.")}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>{t("Tentar novamente")}</Button>
        </div>
      ) : messages.length === 0 ? (
        <p className="text-sm text-text-muted">{kind === "receipt" ? t("Ainda não há imagens ou documentos recebidos neste chat.") : t("Ainda não há mensagens de texto recebidas neste chat.")}</p>
      ) : (
        <select
          id={id} value={value} onChange={(event) => onChange(event.target.value)}
          required={required} disabled={disabled}
          className="h-11 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 lg:h-9"
        >
          <option value="">{t("Selecione uma mensagem")}</option>
          {messages.map((message) => <option key={message.id} value={message.id}>
            {message.type === "image" ? t("Imagem") : message.type === "document" ? t("Documento") : message.type === "location" ? t("Localização") : t("Texto")} · {localOrderDate(message.sent_at, locale)}
          </option>)}
        </select>
      )}
      {kind === "receipt" && value && (
        <Button variant="link" asChild>
          <a href={mediaSrc(value)} target="_blank" rel="noopener noreferrer">{t("Abrir comprovante")}</a>
        </Button>
      )}
    </div>
  );
}
