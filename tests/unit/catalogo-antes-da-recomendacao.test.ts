import { describe, expect, it } from 'vitest';
import { avaliarConsultaCatalogo, criarConsultaCatalogo, INSTRUCAO_CATALOGO } from '@/lib/agent-engine/agent/consulta-catalogo';
import { catalogoGate } from '@/lib/agent-engine/guardrails/before-send';
import { tokenizar } from '@/lib/catalogo/busca';

describe('catálogo antes da recomendação', () => {
  it.each([
    '¿Buscas consola nueva o usada?', '¿Lo quieres inalámbrico o con cable?',
    'El taladro cuesta ₡14.950 e incluye dos baterías.', 'Sí tengo una opción.',
    'Temos modelos novos e usados.', 'O preço é R$ 100.',
  ])('veta sem consulta: %s', body => {
    expect(avaliarConsultaCatalogo(body, { disponivel: true, consultou: false }))
      .toMatchObject({ pass: false, code: 'catalogo_sin_consulta' });
  });
  it.each(['¡Hola! Soy tu asistente.', 'Gracias por escribirnos.', '¿Qué tipo de herramienta buscas?', 'Gracias por tu nueva consulta.', '¿Quieres una nueva foto?'])('não força busca para %s', body => {
    expect(avaliarConsultaCatalogo(body, { disponivel: true, consultou: false })).toEqual({ pass: true });
  });
  it('não impõe ferramenta que o agente não tem', () => {
    expect(avaliarConsultaCatalogo('El precio es $20')).toEqual({ pass: true });
  });
  it.each([
    '¿Me compartís una captura del anuncio? Así te confirmo el precio exacto.',
    '¿Me pasás el código? Así le puedo confirmar el precio correcto.',
    'Mandame una captura. Así te digo el precio.',
  ])('aceita pedir uma referência sem afirmar preço: %s', body => {
    expect(avaliarConsultaCatalogo(body, { disponivel: true, consultou: false })).toEqual({ pass: true });
  });
  it.each([
    '¿Me compartís una captura? Así te confirmo el precio exacto: ₡14.950.',
    'La cámara está disponible. ¿Me compartís una captura? Así te confirmo el precio exacto.',
    '¿Lo quieres inalámbrico o con cable? ¿Me pasás el código? Así te confirmo el precio.',
    '¿Me compartís una captura? Así te confirmo el precio exacto. Cuesta 14950.',
  ])('mantém o veto quando a pergunta inclui afirmações sem consulta: %s', body => {
    expect(avaliarConsultaCatalogo(body, { disponivel: true, consultou: false }))
      .toMatchObject({ pass: false, code: 'catalogo_sin_consulta' });
  });
  it('só considera consulta concluída; recusas, falhas e chamadas em voo não contam', () => {
    const c = criarConsultaCatalogo();
    c.estado.disponivel = true;
    for (const falha of [null, { error: 'falhou' }, { permitido: false }, undefined]) c.registrar(falha);
    expect(c.estado.consultou).toBe(false);
    expect(avaliarConsultaCatalogo('¿Nueva o usada?', c.estado).pass).toBe(false);
    c.registrar({ produtos: [] });
    expect(c.estado.consultou).toBe(true);
    expect(criarConsultaCatalogo().estado.consultou).toBe(false);
  });
  it('o gate usa o estado do turno, não a disponibilidade da configuração', () => {
    expect(catalogoGate.evaluate({ body: 'Cuesta $20', catalogo: { disponivel: true, consultou: false } } as never).pass).toBe(false);
    expect(catalogoGate.evaluate({ body: 'Cuesta $20', catalogo: { disponivel: true, consultou: true } } as never).pass).toBe(true);
  });
  it('mesmo depois da busca, não oferece com cabo quando só voltou sem fio', () => {
    const c = criarConsultaCatalogo(); c.estado.disponivel = true;
    c.registrar({ produtos: [{ nome: 'Taladro', descricao: 'Taladro inalámbrico. Incluye cable de carga.' }] });
    expect(avaliarConsultaCatalogo('¿Inalámbrico o con cable?', c.estado)).toMatchObject({ pass: false, code: 'catalogo_variante_no_confirmada' });
    expect(avaliarConsultaCatalogo('¿Quieres ver el taladro inalámbrico?', c.estado).pass).toBe(true);
    expect(avaliarConsultaCatalogo('El taladro es inalámbrico.', c.estado).pass).toBe(true);
    c.registrar({ produtos: [{ nome: 'Taladro con cable' }] });
    expect(avaliarConsultaCatalogo('¿Inalámbrico o con cable?', c.estado).pass).toBe(true);
  });
  it('una consola sin condición explícita no habilita nueva/usada', () => {
    const c = criarConsultaCatalogo(); c.estado.disponivel = true;
    c.registrar({ produtos: [{ nome: 'Consola portátil' }] });
    expect(avaliarConsultaCatalogo('¿Nueva o usada?', c.estado).pass).toBe(false);
  });
  it('ensina consultas separadas, retificações e não inventa variantes', () => {
    expect(INSTRUCAO_CATALOGO).toContain('procure cada uma separadamente');
    expect(INSTRUCAO_CATALOGO).toContain('pedidos substituídos');
    expect(INSTRUCAO_CATALOGO).toContain('variantes que o catálogo realmente devolveu');
    expect(tokenizar('Y herramientas').palavras).toEqual(['herramientas']);
  });
});

describe("live catalog unavailable", () => {
  it("cannot quote earlier price or assert missing stock after failed lookup", () => {
    const c = criarConsultaCatalogo(); c.estado.disponivel = true;
    c.registrar({ fonte: "woocommerce_live", produtos: [], motivo: "woocommerce_indisponivel" });
    expect(avaliarConsultaCatalogo("Cuesta ₡25.000", c.estado)).toMatchObject({ pass: false, code: "catalogo_woo_sem_confirmacao" });
    expect(avaliarConsultaCatalogo("No tenemos ese artículo", c.estado)).toMatchObject({ pass: false });
    expect(avaliarConsultaCatalogo("No pude confirmar el precio ni el stock; voy a consultar con el equipo", c.estado)).toEqual({ pass: true });
    c.registrar({ fonte: "woocommerce_live", produtos: [{ nome: "Producto" }] });
    expect(avaliarConsultaCatalogo("Cuesta ₡25.000", c.estado)).toEqual({ pass: true });
  });
});
