"use client";

import { useState } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

interface Props {
  agentId: string;
  initial: boolean;
  disabled?: boolean;
}

export function RascunhosDePedidos({ agentId, initial, disabled }: Props) {
  const t = useT();
  const [enabled, setEnabled] = useState(initial);
  const [pending, setPending] = useState(false);
  const id = `order_drafts_enabled_${agentId}`;

  async function toggle(value: boolean) {
    setPending(true);
    try {
      await apiClient.patch(`/api/v1/ai/agents/${agentId}`, {
        config: { order_drafts_enabled: value },
      });
      setEnabled(value);
    } catch (error) {
      showApiError(error);
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="space-y-3 p-4">
      <h3 className="text-sm font-medium">{t("Rascunhos automáticos de pedidos")}</h3>
      <p className="text-xs text-muted-foreground" id={`${id}_hint`}>
        {t("No atendimento automático, só prepara um rascunho se o cliente confirmar por texto o código do produto, a quantidade, a forma de pagamento e a entrega. A equipe revisa frete e pagamento. O agente não confirma nem registra cobranças.")}
      </p>
      <div className="flex items-center gap-2">
        <Switch
          id={id}
          aria-describedby={`${id}_hint`}
          checked={enabled}
          disabled={disabled || pending}
          onCheckedChange={(value) => void toggle(value)}
        />
        <Label htmlFor={id}>{t("Ativar rascunhos de pedidos neste agente")}</Label>
      </div>
    </Card>
  );
}
