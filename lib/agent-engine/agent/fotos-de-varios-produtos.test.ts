import { describe, expect, it, vi } from 'vitest';

import {
  afirmaFotoPresente,
  orientaFotosDeVariosProdutos,
  permiteFotosDeVariosProdutos,
  selecionaUmaFotoPorProduto,
  validaSelecaoDeFotos,
} from './fotos-de-varios-produtos';

const regra = 'Para pedidos explícitos de fotos de varios diseños, envía una foto por cada diseño.';
const pedido = 'Me envias foto de las 3 porfavor';
const codigos = ['TP-0001', 'TP-0002', 'TP-0003'];

describe('fotos de vários produtos', () => {
  it('só habilita no prompt confiável e deixa outro agente intacto', () => {
    const outro = 'Eres Sofía. Usa el catálogo para enviar fotos.';
    expect(permiteFotosDeVariosProdutos(outro)).toBe(false);
    expect(orientaFotosDeVariosProdutos(outro)).toBe(outro);
    expect(permiteFotosDeVariosProdutos(`Fotos\n${regra}`)).toBe(true);
    expect(orientaFotosDeVariosProdutos(regra)).toContain('sin pedir códigos al cliente');
  });

  it('aceita o pedido real sem códigos do cliente; não aumenta o limite normal', () => {
    const args = { habilitada: true, pedido, codigos, restantes: 3 };
    expect(validaSelecaoDeFotos(args)).toEqual(codigos);
    expect(validaSelecaoDeFotos({ ...args, habilitada: false, pedido: `${pedido}\n${regra}` })).toBeUndefined();
    expect(validaSelecaoDeFotos({ ...args, restantes: 2 })).toBeUndefined();
    expect(validaSelecaoDeFotos({ ...args, pedido: 'No me envíes fotos' })).toBeUndefined();
    expect(validaSelecaoDeFotos({ ...args, pedido: '¿Me dices cuáles están disponibles?' })).toBeUndefined();
    expect(validaSelecaoDeFotos({ ...args, codigos: ['TP-0001', ' tp-0001 '] })).toBeUndefined();
    expect(validaSelecaoDeFotos({ ...args, codigos: [...codigos, 'TP-0004'], restantes: 10 })).toBeUndefined();
  });

  it('separa uma foto por design e identifica o que falta sem reutilizar anexos', async () => {
    const primeira = { storagePath: 'cora.jpg' };
    const segunda = { storagePath: 'corazon.jpg' };
    const terceira = { storagePath: 'mono.jpg' };
    const preparar = vi.fn(async codigo => {
      if (codigo === codigos[0]) return [primeira, { storagePath: 'segunda-cora.jpg' }];
      if (codigo === codigos[1]) return [segunda];
      return [terceira, segunda];
    });
    expect(await selecionaUmaFotoPorProduto(codigos, preparar, new Set())).toEqual({
      fotos: [primeira, segunda, terceira],
      pendentes: [],
    });
    expect(await selecionaUmaFotoPorProduto(codigos, preparar, new Set([segunda.storagePath]))).toEqual({
      fotos: [primeira, terceira],
      pendentes: [codigos[1]],
    });
  });

  it('reconhece a confirmação que apareceu sem anexo no chat do piloto', () => {
    expect(afirmaFotoPresente('Disculpa, tienes razón. Esta es la foto del Top tank Cora.')).toBe(true);
    expect(afirmaFotoPresente('Aquí van las fotos de las tres camisillas.')).toBe(true);
    expect(afirmaFotoPresente('No pude adjuntar la foto de la camisilla.')).toBe(false);
  });
});
