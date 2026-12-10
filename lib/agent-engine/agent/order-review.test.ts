import { describe, expect, it } from 'vitest';
import { indicatesOrderReview } from './order-review';

describe('possible purchase, for human review only', () => {
  it.each(['Quiero comprar una','Listo, quiero comprar una','Quiero comprar una. ¿Cuánto cuesta el envío?','Me la llevo','Mandámelo','Confirmo el pedido','Quiero pedirlo'])(
    'marks %s even without SKU, price, delivery or payment', body => expect(indicatesOrderReview(body,null)).toBe(true),
  );
  it.each(['¿Cuánto vale?', 'Quiero comprar una?', '¿Puedo comprar una?', 'Quiero comprar una. ¿Y si llega mañana?', 'Quiero más información sobre la cámara ABC123', 'Listo, quiero más información sobre la cámara ABC123', 'Me interesa la bici', 'No quiero comprar una','Quiero comprar si llega hoy','Ya lo cancelo','Quiero cotizar','Sí'])(
    'does not mark %s without current purchase evidence', body => expect(indicatesOrderReview(body,null)).toBe(false),
  );
  it('accepts a short affirmative after an explicit order question, not a quote or any other question', () => {
    expect(indicatesOrderReview('Si correcto','Total por confirmar. ¿Confirmás el pedido?')).toBe(true);
    expect(indicatesOrderReview('sí, por favor','¿Querés que te cotice?')).toBe(false);
    expect(indicatesOrderReview('Sí, pero solo una','¿Confirmás el pedido?')).toBe(false);
  });
});
