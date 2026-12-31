# Catálogo en vivo y biblioteca comercial

## Qué cambia y cómo configurarlo

- En cada empresa, **Productos → WooCommerce**, vincular la tienda HTTPS con su propia clave de lectura. Una conexión nueva usa consulta en vivo; una existente conserva sincronización hasta que su administrador la cambie explícitamente. Nunca copiar credenciales entre empresas.
- En modo en vivo la tienda es la fuente de precio, moneda, existencia, descripción y variantes. Orbit consulta por nombre, categoría, SKU o referencia exacta. Una búsqueda parcial o API caída no significa que el producto no exista. El agente debe pedir confirmación si hay incertidumbre.
- No se crean filas ni archivos de catálogo por esta consulta. Los archivos que se envían quedan en el historial privado de la conversación, con las reglas vigentes de retención. Fotos JPEG/PNG/WebP válidas; WebP se convierte para el envío. Hasta dos fotos iniciales, más si se piden; los videos son MP4 directos de la ficha de la tienda (hasta 16 MB). No se debe prometer un video de YouTube o enlace incompatible como adjunto.
- En **Archivos comerciales** subir catálogo PDF, ficha, imagen QR, MP4 u otro formato admitido con título claro, categoría y descripción de cuándo usarlo. El administrador o gestor revisa y activa cada archivo; por defecto no está disponible para enviar. La capacidad **Buscar archivos comerciales** debe estar autorizada en el agente. Los QR de pago sólo corresponden a la solicitud actual de instrucciones de pago.
- Pedidos conserva la cotización de cada venta real, no una copia de todos los productos. La confirmación humana consulta SKU/variante exactos, valida stock y precio CRC y conserva un comprobante de importe sólo durante la operación. El flujo automático anterior que dependía de información local falla cerrado para empresas en vivo; la bandeja de posibles pedidos y la verificación humana siguen siendo el camino recomendado. No se altera moneda ni flujos de cobro.
- No borrar fichas o fotos históricas al activar esta actualización. Cambiar una organización de nuevo al modo sincronizado exige revisar antes la vigencia del catálogo importado; las demás organizaciones quedan intactas.

## Puertas de lanzamiento

1. Migraciones 0456, 0457, 0458 y baseline en CI: instalar y actualizar una base con datos; probar aislamiento de dos organizaciones y ACL.
2. Validar en una empresa de prueba: búsqueda por SKU real, variante, cambio de precio/stock, tienda desconectada, moneda incorrecta, dos fotos y un MP4.
3. Subir PDF y QR sintéticos (sin cuentas reales), intentar enviar inactivo; aprobar, enviar a número de prueba autorizado, comprobar recepción y que un fallo no se registre como entrega. Repetir con dos organizaciones y verificar que ninguna pueda descargar ni enviar el archivo ajeno.
4. Crear pedido de prueba humano con cantidades correctas y precio de la tienda, simular referencia inexistente y API caída. Verificar que una repetición no duplique el pedido y que nadie pueda crear cotizaciones desde el navegador.
5. Mantener Sofía y Noa en su modo actual hasta validar el piloto. No activar clientes reales ni eliminar los datos anteriores durante esta prueba.
