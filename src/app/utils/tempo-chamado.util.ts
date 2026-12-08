import type { Chamado, PausaGeralChamados } from "../models/chamado.model";

export function totalPausaGeralMs(pausa: PausaGeralChamados, agora: number): number {
  const inicio = pausa.iniciadaEm?.toMillis();
  return pausa.acumuladoMs + (inicio === undefined ? 0 : Math.max(0, agora - inicio));
}

export function tempoPausaIndividualMs(chamado: Chamado, pausaGeralTotalMs: number, agora: number): number {
  const inicio = chamado.pausaAtendimentoDesde?.toMillis();
  const sobreposicao = Math.max(0, pausaGeralTotalMs - (chamado.pausaGeralNaPausaIndividualMs ?? 0));
  const atual = inicio === undefined ? 0 : Math.max(0, agora - inicio - sobreposicao);
  return Math.max(0, chamado.tempoPausadoMs ?? 0) + atual;
}

export function tempoAtivoChamadoMs(
  chamado: Chamado,
  inicio: number,
  pausa: PausaGeralChamados,
  agora: number
): number {
  const totalGeral = totalPausaGeralMs(pausa, agora);
  const pausaGeralDoChamado = Math.max(0, totalGeral - (chamado.pausaGeralNaAberturaMs ?? 0));
  return Math.max(0, agora - inicio - pausaGeralDoChamado - tempoPausaIndividualMs(chamado, totalGeral, agora));
}
