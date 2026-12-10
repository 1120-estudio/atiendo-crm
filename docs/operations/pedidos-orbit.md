# Pedidos de venta por conversación

Módulo de CRM para pedidos en CRC. No modifica las órdenes importadas, Leads, campañas, inventario, mensajería ni automatizaciones de Meta.

1. Pulsa **Nuevo pedido** debajo del encabezado de la conversación. **Pedidos de esta conversación** abre el historial del chat. Selecciona el SKU y la variante exacta, cantidad, pago y entrega. Vincula el mensaje de entrega sin copiar sus datos. Confirma el costo de envío. Orbit toma el precio del SKU al guardar; el borrador no reserva existencias.
2. **Prepago:** vincula el mensaje de comprobante y valida el ingreso en la fuente de pago. Solo entonces usa **Confirmar pago**. El módulo no analiza el archivo. Si el importe no coincide, el pedido pasa a **Requiere atención** sin ingreso.
3. **Contraentrega:** confirma el pedido con datos completos; registra despacho y entrega, o entrega al retirar. Solo cuando el negocio recibe el dinero usa **Registrar cobro**, con la fecha efectiva. Entregado no implica cobrado.
4. Vincula la factura como referencia, no como prueba de pago. Los gestores pueden estornar un cobro total con motivo, sin borrar el movimiento. Pagos y devoluciones parciales son excepciones que se escalan; la cancelación conserva el historial.
5. **Rendimiento** agrupa confirmaciones por fecha de confirmación, y cobros y estornos por la fecha efectiva en Costa Rica. Separa producto y envío. Neto = producto + envío − devoluciones. Las colas reflejan pendientes actuales.
6. Borradores automáticos: opción por agente, apagada inicialmente. El agente puede usar los datos que recibió en varios mensajes y enviarlos en un solo resumen de cierre. Un “sí” directo al resumen completo, o una confirmación completa por escrito, puede generar un borrador. La referencia y variante se validan en el catálogo. Cuando coincide con el turno de pase a una persona, el borrador se intenta registrar antes del pase. La asesora revisa datos, envío y cobro: este paso no envía mensajes adicionales ni lee comprobantes. Si falta una elección, hay una condición o cambió el pedido, no se usa el resumen anterior.

## Operación del sistema

- La navegación sigue el catálogo del CRM. Inbox inicia o abre un pedido; el catálogo valida el SKU y precio; la bitácora de movimientos alimenta Rendimiento. La misma visibilidad de conversación se aplica a sus pedidos. Recepción o entrega nunca modifica por sí sola el dinero en caja.
- Rol, sesión, organización, versión del pedido y clave por acción se validan antes de escribir. Los cambios simultáneos se resuelven mediante bloqueo y recarga. La aplicación no puede escribir directamente el estado o la bitácora. Cada movimiento conserva su fecha efectiva, hora de registro y responsable.
- Un conflicto o error real no se presenta como lista vacía. Un importe dudoso detiene la gestión en **Requiere atención** sin generar cobro. La asesora vuelve a la fuente, corrige y reintenta.
- El módulo solo enlaza al mensaje de evidencia; no cambia las configuraciones de visión de IA que ya existían. No se habilita un agente automáticamente.
- Migración versionada 0453 y bloque en baseline. Validar con roles en un ambiente de pruebas antes de publicar.

En prepago, si el cliente confirma el resumen con un «sí» y enseguida envía un único archivo o foto sin texto, el borrador conserva la confirmación escrita. El adjunto no confirma ni registra el pago. Si hay otro mensaje que cambia el pedido o no se puede distinguir la confirmación, lo revisa la asesora.
