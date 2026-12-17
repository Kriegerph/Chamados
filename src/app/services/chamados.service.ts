import { Injectable, NgZone } from "@angular/core";
import {
  addDoc,
  collection,
  CollectionReference,
  DocumentData,
  Timestamp,
  deleteDoc,
  doc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  updateDoc
} from "firebase/firestore";
import { BehaviorSubject, map } from "rxjs";
import { DataState } from "../models/data-state.model";
import { AuthService, AuthState } from "./auth.service";
import { FirebaseService } from "./firebase.service";
import { Chamado, MotivoPausaAtendimento, PausaGeralChamados } from "../models/chamado.model";
import { tempoAtivoChamadoMs, tempoPausaIndividualMs, totalPausaGeralMs } from "../utils/tempo-chamado.util";

@Injectable({
  providedIn: "root"
})
export class ChamadosService {
  private readonly todosStateSubject = new BehaviorSubject<DataState<Chamado[]>>({
    status: "loading",
    data: [],
    error: null
  });
  readonly todosState$ = this.todosStateSubject.asObservable();
  readonly todos$ = this.todosState$.pipe(map((state) => state.data));
  private readonly pausaGeralSubject = new BehaviorSubject<DataState<PausaGeralChamados>>({
    status: "loading",
    data: { iniciadaEm: null, acumuladoMs: 0 },
    error: null
  });
  readonly pausaGeral$ = this.pausaGeralSubject.asObservable();
  private unsubscribeTodos?: () => void;
  private unsubscribePausaGeral?: () => void;
  private currentUid: string | null = null;

  constructor(
    private readonly firebase: FirebaseService,
    private readonly auth: AuthService,
    private readonly zone: NgZone
  ) {
    this.auth.authViewState$.subscribe({
      next: (authState) => this.handleAuthChange(authState),
      error: (err) => {
        console.error("Erro no authState", err);
        this.stopListener();
        this.emitState({
          status: "error",
          data: [],
          error: this.toErrorMessage(err)
        });
      }
    });
  }

  private getChamadosCol(uid: string): CollectionReference<DocumentData> {
    return collection(this.firebase.db, "users", uid, "chamados");
  }

  private getUsuarioRef(uid: string) {
    return doc(this.firebase.db, "users", uid);
  }

  private lerPausaGeral(dados?: DocumentData): PausaGeralChamados {
    const pausa = dados?.["pausaGeralChamados"];
    return {
      iniciadaEm: this.getTimestamp(pausa?.iniciadaEm),
      acumuladoMs: Math.max(0, this.normalizeTempoAtendimentoMinutos(pausa?.acumuladoMs) ?? 0),
      retomadaEm: this.getTimestamp(pausa?.retomadaEm)
    };
  }

  private getUidOrThrow(): string {
    const uid = this.auth.getUid();
    if (!uid) {
      throw new Error("Faça login.");
    }
    return uid;
  }

  async addChamadoNovo(data: {
    motivo: string;
    empresaId: string;
    empresa: string;
    funcionarioId: string;
    funcionario: string;
    data: string;
    tempoAtendimentoMinutos?: number | null;
  }) {
    const uid = this.getUidOrThrow();
    const tempoAtendimentoMinutos = this.normalizeTempoAtendimentoMinutos(
      data.tempoAtendimentoMinutos
    );
    const payload: Omit<Chamado, "id"> = {
      motivo: data.motivo,
      cliente: data.empresa,
      clienteNome: data.empresa,
      empresa: data.empresa,
      empresaId: data.empresaId,
      funcionario: data.funcionario,
      funcionarioId: data.funcionarioId,
      data: data.data,
      status: "aberto",
      resolucao: "",
      origem: "manual",
      criadoEm: serverTimestamp() as any,
      dataFechamento: null,
      concluidoEm: null,
      dataFimAtendimento: null,
      tempoAtendimento: tempoAtendimentoMinutos,
      tempoAtendimentoMinutos,
      tipoCadastro: "novo"
    };
    const ref = doc(this.getChamadosCol(uid));
    const tempos = await runTransaction(this.firebase.db, async (transaction) => {
      const pausa = this.lerPausaGeral((await transaction.get(this.getUsuarioRef(uid))).data());
      const inicio = Timestamp.now();
      const campos = {
        dataInicioAtendimento: inicio,
        pausaGeralNaAberturaMs: totalPausaGeralMs(pausa, inicio.toMillis())
      };
      transaction.set(ref, { ...payload, ...campos });
      return campos;
    });
    this.applyLocalUpsert({
      id: ref.id,
      ...payload,
      ...tempos,
      criadoEm: Timestamp.now()
    });
  }

  async addChamadoAntigo(data: {
    motivo: string;
    empresaId: string;
    empresa: string;
    funcionarioId: string;
    funcionario: string;
    data: string;
    resolucao: string;
    contextoSistemaId: string;
    sistemasRelacionados?: string[];
    tempoAtendimentoMinutos?: number | null;
  }) {
    const uid = this.getUidOrThrow();
    const dataInicioAtendimento = Timestamp.now();
    const tempoAtendimentoMinutos = this.normalizeTempoAtendimentoMinutos(
      data.tempoAtendimentoMinutos
    );
    const payload: Omit<Chamado, "id"> = {
      motivo: data.motivo,
      cliente: data.empresa,
      clienteNome: data.empresa,
      empresa: data.empresa,
      empresaId: data.empresaId,
      funcionario: data.funcionario,
      funcionarioId: data.funcionarioId,
      contextoSistemaId: data.contextoSistemaId.trim(),
      sistemasRelacionados: this.normalizeSistemaIds(
        data.sistemasRelacionados,
        data.contextoSistemaId
      ),
      data: data.data,
      status: "concluido",
      resolucao: data.resolucao,
      origem: "manual",
      criadoEm: serverTimestamp() as any,
      dataFechamento: serverTimestamp() as any,
      concluidoEm: serverTimestamp() as any,
      dataInicioAtendimento,
      dataFimAtendimento: dataInicioAtendimento,
      tempoAtendimento: tempoAtendimentoMinutos,
      tempoAtendimentoMinutos,
      tipoCadastro: "antigo"
    };
    const ref = await addDoc(this.getChamadosCol(uid), payload);
    this.applyLocalUpsert({
      id: ref.id,
      ...payload,
      criadoEm: Timestamp.now(),
      concluidoEm: Timestamp.now()
    });
  }

  async finalizarChamado(
    id: string,
    data: {
      resolucao: string;
      motivo?: string;
      contextoSistemaId: string;
      sistemasRelacionados?: string[];
      empresaId?: string;
      empresa?: string;
      funcionarioId?: string;
      funcionario?: string;
    }
  ) {
    const uid = this.getUidOrThrow();
    const ref = doc(this.firebase.db, "users", uid, "chamados", id);
    const payload: Partial<Chamado> & { concluidoEm: any; dataFechamento: any } = {
      status: "concluido",
      resolucao: data.resolucao,
      contextoSistemaId: data.contextoSistemaId.trim(),
      sistemasRelacionados: this.normalizeSistemaIds(
        data.sistemasRelacionados,
        data.contextoSistemaId
      ),
      concluidoEm: serverTimestamp() as any,
      dataFechamento: serverTimestamp() as any
    };

    if (typeof data.motivo === "string") {
      payload.motivo = data.motivo;
    }

    if (data.empresaId && data.empresa && data.funcionarioId && data.funcionario) {
      payload.empresaId = data.empresaId;
      payload.empresa = data.empresa;
      payload.funcionarioId = data.funcionarioId;
      payload.funcionario = data.funcionario;
      payload.cliente = data.empresa;
      payload.clienteNome = data.empresa;
    }

    const finalizacao = await runTransaction(this.firebase.db, async (transaction) => {
      const snapshot = await transaction.get(ref);
      const chamado = snapshot.data() as Chamado | undefined;
      if (!chamado) throw new Error("Chamado não encontrado.");
      if (chamado.status === "concluido") return null;

      const pausa = this.lerPausaGeral((await transaction.get(this.getUsuarioRef(uid))).data());
      const dataFimAtendimento = Timestamp.now();
      const dataInicioAtendimento = this.getInicioAtendimento(chamado);
      const patch = { ...payload, dataFimAtendimento };
      if (dataInicioAtendimento) {
        const inicio = dataInicioAtendimento.toMillis();
        const fim = dataFimAtendimento.toMillis();
        const ativoMs = tempoAtivoChamadoMs(chamado, inicio, pausa, fim);
        const minutos = Math.floor(ativoMs / 60_000);
        patch.dataInicioAtendimento = dataInicioAtendimento;
        // O chamado concluído carrega o desconto total, incluindo a pausa geral.
        patch.tempoPausadoMs = Math.max(0, fim - inicio - ativoMs);
        patch.tempoAtendimentoMinutos = minutos;
        patch.tempoAtendimento = minutos;
      }
      patch.pausaAtendimentoDesde = null;
      patch.motivoPausaAtendimento = null;

      transaction.update(ref, patch);
      return patch;
    });

    if (!finalizacao) return;
    this.applyLocalPatch(id, {
      ...finalizacao,
      concluidoEm: finalizacao.dataFimAtendimento,
      dataFechamento: finalizacao.dataFimAtendimento
    });
  }

  async alterarPausaGeral(pausar: boolean): Promise<void> {
    const ref = this.getUsuarioRef(this.getUidOrThrow());
    await runTransaction(this.firebase.db, async (transaction) => {
      const pausa = this.lerPausaGeral((await transaction.get(ref)).data());
      if (Boolean(pausa.iniciadaEm) === pausar) return;

      const agora = Timestamp.now();
      transaction.set(ref, {
        pausaGeralChamados: {
          iniciadaEm: pausar ? agora : null,
          acumuladoMs: totalPausaGeralMs(pausa, agora.toMillis()),
          retomadaEm: pausar ? pausa.retomadaEm ?? null : agora
        }
      }, { merge: true });
    });
  }

  async alterarPausaAtendimento(
    id: string,
    pausar: boolean,
    motivo: MotivoPausaAtendimento | null = null
  ): Promise<boolean> {
    const uid = this.getUidOrThrow();
    const ref = doc(this.firebase.db, "users", uid, "chamados", id);
    const patch = await runTransaction(this.firebase.db, async (transaction) => {
      const chamado = (await transaction.get(ref)).data() as Chamado | undefined;
      if (chamado?.status !== "aberto") throw new Error("O chamado não está mais em aberto.");

      const pausaAtiva = this.getTimestamp(chamado.pausaAtendimentoDesde);
      if (Boolean(pausaAtiva) === pausar) return null;

      const pausaGeral = this.lerPausaGeral((await transaction.get(this.getUsuarioRef(uid))).data());
      if (pausaGeral.iniciadaEm) throw new Error("Desative a pausa geral para alterar a pausa individual.");

      const agora = Timestamp.now();
      const totalGeral = totalPausaGeralMs(pausaGeral, agora.toMillis());
      const campos = pausar
        ? {
          pausaAtendimentoDesde: agora,
          pausaGeralNaPausaIndividualMs: totalGeral,
          motivoPausaAtendimento: motivo
        }
        : {
          pausaAtendimentoDesde: null,
          motivoPausaAtendimento: null,
          tempoPausadoMs: tempoPausaIndividualMs(chamado, totalGeral, agora.toMillis())
        };
      transaction.update(ref, campos);
      return campos;
    });
    // O listener aplica a mudança na tela, inclusive quando outra aba já atualizou o chamado.
    return patch !== null;
  }

  async alterarMotivoPausaAtendimento(
    id: string,
    inicioPausa: Timestamp,
    motivo: MotivoPausaAtendimento | null
  ): Promise<boolean> {
    const uid = this.getUidOrThrow();
    const ref = doc(this.firebase.db, "users", uid, "chamados", id);
    return runTransaction(this.firebase.db, async (transaction) => {
      const chamado = (await transaction.get(ref)).data() as Chamado | undefined;
      if (chamado?.status !== "aberto") throw new Error("O chamado não está mais em aberto.");

      const pausaAtiva = this.getTimestamp(chamado.pausaAtendimentoDesde);
      if (!pausaAtiva?.isEqual(inicioPausa)) {
        throw new Error("A pausa mudou enquanto o menu estava aberto. Confira o estado atual do chamado.");
      }
      if ((chamado.motivoPausaAtendimento ?? null) === motivo) return false;

      transaction.update(ref, { motivoPausaAtendimento: motivo });
      return true;
    });
  }

  async updateChamado(id: string, data: Partial<Omit<Chamado,
    "dataInicioAtendimento" | "dataFimAtendimento" | "pausaAtendimentoDesde" | "tempoPausadoMs" |
    "pausaGeralNaAberturaMs" | "pausaGeralNaPausaIndividualMs" | "motivoPausaAtendimento"
  >>) {
    const uid = this.getUidOrThrow();
    const ref = doc(this.firebase.db, "users", uid, "chamados", id);
    const patch: Partial<Chamado> = { ...data };

    if ("contextoSistemaId" in data || "sistemasRelacionados" in data) {
      const contextoSistemaId = typeof data.contextoSistemaId === "string"
        ? data.contextoSistemaId.trim()
        : "";

      patch.contextoSistemaId = contextoSistemaId;
      patch.sistemasRelacionados = this.normalizeSistemaIds(
        data.sistemasRelacionados,
        contextoSistemaId
      );
    }

    if (!("data" in patch) && !("tempoAtendimentoMinutos" in patch)) {
      await updateDoc(ref, patch);
      this.applyLocalPatch(id, patch);
      return;
    }

    const edicao = await runTransaction(this.firebase.db, async (transaction) => {
      const snapshot = await transaction.get(ref);
      const chamado = snapshot.data() as Chamado | undefined;
      if (!chamado) throw new Error("Chamado não encontrado.");

      const campos = { ...patch };
      if (chamado.status === "aberto") {
        // Chamados legados podem guardar o horário original no campo de data editável.
        const inicio = this.getInicioAtendimento(chamado);
        if (!this.getTimestamp(chamado.dataInicioAtendimento) && inicio) {
          campos.dataInicioAtendimento = inicio;
        }
      } else if (typeof campos.tempoAtendimentoMinutos === "number") {
        const fimRegistrado = this.getTimestamp(chamado.dataFimAtendimento) ??
          this.getTimestamp(chamado.dataFechamento) ?? this.getTimestamp(chamado.concluidoEm);
        const fim = chamado.tipoCadastro === "antigo"
          ? this.getTimestamp(chamado.criadoEm) ?? fimRegistrado
          : fimRegistrado;
        if (fim) {
          campos.dataInicioAtendimento = Timestamp.fromMillis(
            fim.toMillis() - campos.tempoAtendimentoMinutos * 60_000
          );
        }
      }

      transaction.update(ref, campos);
      return campos;
    });
    this.applyLocalPatch(id, edicao);
  }

  async deleteChamado(id: string) {
    const uid = this.getUidOrThrow();
    const ref = doc(this.firebase.db, "users", uid, "chamados", id);
    await deleteDoc(ref);
    this.applyLocalRemove(id);
  }

  private handleAuthChange(authState: AuthState) {
    if (authState.status === "loading") {
      this.emitState({
        status: "loading",
        data: this.todosStateSubject.value.data,
        error: null
      });
      return;
    }

    if (authState.status === "error") {
      this.stopListener();
      this.emitState({
        status: "error",
        data: [],
        error: authState.error || "Falha ao resolver autenticação."
      });
      return;
    }

    const uid = authState.user?.uid ?? null;
    if (!uid) {
      this.stopListener();
      this.emitState({
        status: "ready",
        data: [],
        error: null
      });
      return;
    }

    if (uid === this.currentUid) return;

    this.stopListener();
    this.currentUid = uid;
    this.emitState({
      status: "loading",
      data: [],
      error: null
    });
    this.startListener(uid);
  }

  private startListener(uid: string) {
    this.unsubscribePausaGeral = onSnapshot(
      this.getUsuarioRef(uid),
      (snapshot) => this.zone.run(() => this.pausaGeralSubject.next({
        status: "ready",
        data: this.lerPausaGeral(snapshot.data()),
        error: null
      })),
      (error) => this.zone.run(() => this.pausaGeralSubject.next({
        status: "error",
        data: this.pausaGeralSubject.value.data,
        error: this.toErrorMessage(error)
      }))
    );
    this.unsubscribeTodos = onSnapshot(
      this.getChamadosCol(uid),
      (snapshot) => {
        const items = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...this.normalizeChamado(docSnap.data() as Chamado)
        }));
        this.emitState({
          status: "ready",
          data: items,
          error: null
        });
        console.debug(`[Chamados] listener recebeu ${items.length} itens`);
      },
      (error) => {
        console.error("Erro ao escutar chamados", error);
        this.emitState({
          status: "error",
          data: [],
          error: this.toErrorMessage(error)
        });
      }
    );
  }

  private stopListener() {
    if (this.unsubscribeTodos) {
      this.unsubscribeTodos();
      this.unsubscribeTodos = undefined;
    }
    this.unsubscribePausaGeral?.();
    this.unsubscribePausaGeral = undefined;
    this.zone.run(() => this.pausaGeralSubject.next({
      status: "loading",
      data: { iniciadaEm: null, acumuladoMs: 0 },
      error: null
    }));
    this.currentUid = null;
  }

  private emitState(state: DataState<Chamado[]>) {
    this.zone.run(() => this.todosStateSubject.next(state));
  }

  private applyLocalUpsert(chamado: Chamado) {
    const current = this.todosStateSubject.value;
    const filtered = current.data.filter((item) => item.id !== chamado.id);
    this.emitState({
      ...current,
      data: [...filtered, chamado]
    });
  }

  private applyLocalPatch(id: string, patch: Partial<Chamado>) {
    const current = this.todosStateSubject.value;
    const data = current.data.map((item) =>
      item.id === id
        ? {
            ...item,
            ...patch
          }
        : item
    );
    this.emitState({
      ...current,
      data
    });
  }

  private applyLocalRemove(id: string) {
    const current = this.todosStateSubject.value;
    this.emitState({
      ...current,
      data: current.data.filter((item) => item.id !== id)
    });
  }

  private getTimestamp(value: unknown): Timestamp | null {
    if (value instanceof Timestamp) {
      return value;
    }
    if (
      value &&
      typeof value === "object" &&
      typeof (value as Timestamp).toDate === "function" &&
      typeof (value as Timestamp).toMillis === "function"
    ) {
      return value as Timestamp;
    }
    return null;
  }

  private getInicioAtendimento(chamado: Chamado): Timestamp | null {
    return this.getTimestamp(chamado.dataInicioAtendimento) ??
      this.getTimestamp(chamado.criadoEm) ??
      this.getTimestamp(chamado.data);
  }

  private normalizeChamado(chamado: Chamado): Chamado {
    const dataTimestamp = this.getTimestamp(chamado.data);
    const criadoEm = this.getTimestamp(chamado.criadoEm) ?? dataTimestamp;
    const dataInicioAtendimento = this.getInicioAtendimento(chamado);
    const concluidoEm =
      this.getTimestamp(chamado.concluidoEm) ??
      this.getTimestamp(chamado.dataFechamento) ??
      this.getTimestamp(chamado.dataFimAtendimento);
    const dataFimAtendimento =
      this.getTimestamp(chamado.dataFimAtendimento) ??
      this.getTimestamp(chamado.dataFechamento) ??
      concluidoEm;
    const dataFechamento =
      this.getTimestamp(chamado.dataFechamento) ??
      this.getTimestamp(chamado.dataFimAtendimento) ??
      concluidoEm;
    const data = this.normalizeDataField(chamado.data);
    const tempoAtendimentoMinutos =
      this.normalizeTempoAtendimentoMinutos(chamado.tempoAtendimentoMinutos) ??
      this.normalizeTempoAtendimentoMinutos(chamado.tempoAtendimento) ??
      (chamado.status === "concluido" && chamado.tipoCadastro !== "antigo" &&
        dataInicioAtendimento && dataFimAtendimento
        ? this.calcularTempoAtendimentoMinutos(
            dataInicioAtendimento,
            dataFimAtendimento,
            this.getTempoPausadoMs(chamado, dataFimAtendimento)
          )
        : null);

    return {
      ...chamado,
      resolucao: chamado.resolucao || "",
      contextoSistemaId: typeof chamado.contextoSistemaId === "string"
        ? chamado.contextoSistemaId.trim()
        : "",
      sistemasRelacionados: this.normalizeSistemaIds(
        chamado.sistemasRelacionados,
        chamado.contextoSistemaId
      ),
      origem: chamado.origem === "whatsapp" ? "whatsapp" : "manual",
      criadoEm,
      concluidoEm,
      dataFechamento,
      dataInicioAtendimento,
      dataFimAtendimento,
      data,
      tempoAtendimento: tempoAtendimentoMinutos,
      tipoCadastro: chamado.tipoCadastro === "antigo" ? "antigo" : "novo",
      tempoAtendimentoMinutos
    };
  }

  private normalizeDataField(value: unknown): string {
    if (typeof value === "string") {
      return value;
    }

    const timestamp = this.getTimestamp(value);
    if (!timestamp) {
      return "";
    }

    const date = timestamp.toDate();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  }

  private normalizeTempoAtendimentoMinutos(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  private normalizeSistemaIds(value: unknown, contextoSistemaId?: string | null): string[] {
    const contexto = typeof contextoSistemaId === "string" ? contextoSistemaId.trim() : "";
    if (!Array.isArray(value)) {
      return [];
    }

    return [...new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => !!item && item !== contexto)
    )];
  }

  private calcularTempoAtendimentoMinutos(
    dataInicioAtendimento: Timestamp,
    dataFimAtendimento: Timestamp,
    tempoPausadoMs: number
  ): number {
    const tempoAtivoMs = dataFimAtendimento.toMillis() - dataInicioAtendimento.toMillis() - tempoPausadoMs;
    return Math.max(0, Math.floor(tempoAtivoMs / 60000));
  }

  private getTempoPausadoMs(chamado: Chamado, ate: Timestamp): number {
    const acumulado = chamado.tempoPausadoMs ?? 0;
    const desde = this.getTimestamp(chamado.pausaAtendimentoDesde);
    const pausaAtual = desde ? Math.max(0, ate.toMillis() - desde.toMillis()) : 0;
    return Math.max(0, acumulado) + pausaAtual;
  }

  private toErrorMessage(error: unknown): string {
    if (error instanceof Error && error.message) {
      return error.message;
    }
    return "Erro ao carregar chamados.";
  }
}
