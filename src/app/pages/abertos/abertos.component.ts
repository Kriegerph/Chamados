import { CommonModule } from "@angular/common";
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, NgZone } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { Router } from "@angular/router";
import { Timestamp } from "firebase/firestore";
import { BehaviorSubject, combineLatest, defer, map, Observable, startWith, timer } from "rxjs";
import { Chamado, MotivoPausaAtendimento, OrigemChamado, PausaGeralChamados } from "../../models/chamado.model";
import { Cliente } from "../../models/cliente.model";
import { DataState } from "../../models/data-state.model";
import { Empresa, Funcionario } from "../../models/empresa.model";
import { Sistema } from "../../models/sistema.model";
import { ChamadosService } from "../../services/chamados.service";
import { ClientesService } from "../../services/clientes.service";
import { EmpresasService } from "../../services/empresas.service";
import { SistemasService } from "../../services/sistemas.service";
import { ToastService } from "../../services/toast.service";
import { tempoAtivoChamadoMs } from "../../utils/tempo-chamado.util";

type AbertoItemView = Chamado & {
  principalLabel: string;
  secondaryLabel: string;
  isLegacy: boolean;
  aguardandoDesde: number | null;
};

type FiltroFila = "todos" | "em-atendimento" | "pausados" | "aguardando-cliente";

type ControlesFila = {
  filtro: FiltroFila;
  busca: string;
  ordem: "recentes" | "antigos";
};

type AbertosViewModel = {
  carregando: boolean;
  erro: string | null;
  abertos: AbertoItemView[];
  chamadosVisiveis: AbertoItemView[];
  contagensFila: Record<FiltroFila, number>;
  pausaGeral: PausaGeralChamados;
  controlesFila: ControlesFila;
  clientes: Cliente[];
  empresas: Empresa[];
  sistemas: SistemaOptionView[];
  sistemasErro: string | null;
};

type SistemaOptionView = Sistema & {
  id: string;
};

@Component({
  selector: "app-abertos",
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: "./abertos.component.html",
  styleUrl: "./abertos.component.css",
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AbertosComponent {
  @Input() somenteCadastroConcluido = false;
  criandoChamado = false;
  salvandoCadastro = false;
  modoCadastro: "novo" | "antigo" = "novo";
  motivo = "";
  empresaId = "";
  funcionarioId = "";
  data = "";
  tempoChamado = "";
  resolucao = "";
  cadastroContextoSistemaId = "";
  cadastroSistemasRelacionados: string[] = [];
  funcionariosFormulario: Funcionario[] = [];
  carregandoFuncionariosFormulario = false;

  modalAberto = false;
  finalizarId: string | null = null;
  finalizarEmpresaId = "";
  finalizarEmpresaNomeOriginal = "";
  finalizarFuncionarioId = "";
  finalizarFuncionarioNomeOriginal = "";
  finalizarOrigem: OrigemChamado = "manual";
  motivoFinalizar = "";
  resolucaoFinalizar = "";
  finalizarContextoSistemaId = "";
  finalizarSistemasRelacionados: string[] = [];
  finalizarFuncionarios: Funcionario[] = [];
  finalizarCarregandoFuncionarios = false;

  editando = false;
  editId: string | null = null;
  editMotivo = "";
  editData = "";
  editTempoChamado = "";
  editTempoNaoRegistrado = false;
  editTipoCadastro: "novo" | "antigo" = "novo";
  editResolucao = "";
  editStatus: "aberto" | "concluido" = "aberto";
  editUsaEmpresa = false;
  editClienteNomeOriginal = "";
  editEmpresaId = "";
  editEmpresaNomeOriginal = "";
  editFuncionarioId = "";
  editFuncionarioNomeOriginal = "";
  editContextoSistemaId = "";
  editSistemasRelacionados: string[] = [];
  editFuncionarios: Funcionario[] = [];
  editCarregandoFuncionarios = false;

  readonly alterandoPausa = new Set<string>();
  alterandoPausaGeral = false;
  chamadoParaPausar: AbertoItemView | null = null;
  readonly rotulosMotivoPausa: Record<MotivoPausaAtendimento, string> = {
    aguardando_cliente: "Aguardando cliente",
    esperando_resposta_sistema: "Esperando resposta do sistema"
  };
  readonly agora$ = defer(() => timer(1000, 1000).pipe(
    map(() => Date.now()),
    startWith(Date.now())
  ));
  readonly filtrosFila: ReadonlyArray<{ valor: FiltroFila; rotulo: string }> = [
    { valor: "todos", rotulo: "Todos" },
    { valor: "em-atendimento", rotulo: "Em atendimento" },
    { valor: "pausados", rotulo: "Pausados" },
    { valor: "aguardando-cliente", rotulo: "Aguardando cliente" }
  ];
  private readonly controlesFilaSubject = new BehaviorSubject<ControlesFila>({
    filtro: "todos",
    busca: "",
    ordem: "recentes"
  });
  readonly vm$: Observable<AbertosViewModel>;

  constructor(
    private readonly chamadosService: ChamadosService,
    private readonly clientesService: ClientesService,
    private readonly empresasService: EmpresasService,
    private readonly sistemasService: SistemasService,
    private readonly toast: ToastService,
    private readonly router: Router,
    private readonly zone: NgZone,
    private readonly cdr: ChangeDetectorRef
  ) {
    this.data = this.getToday();
    this.vm$ = combineLatest([
      this.chamadosService.todosState$,
      this.clientesService.clientesState$,
      this.empresasService.empresasState$,
      this.sistemasService.sistemasState$,
      this.controlesFilaSubject,
      this.chamadosService.pausaGeral$
    ]).pipe(
      map(([chamadosState, clientesState, empresasState, sistemasState, controlesFila, pausaGeralState]) =>
        this.buildViewModel(chamadosState, clientesState, empresasState, sistemasState, controlesFila, pausaGeralState)
      )
    );
  }

  abrirModalCriacao() {
    this.resetFormularioCadastro();
    this.criandoChamado = true;
    this.cdr.markForCheck();
  }

  fecharModalCriacao() {
    if (this.salvandoCadastro) return;
    this.criandoChamado = false;
  }

  onModoChange() {
    if (this.modoCadastro === "novo") {
      this.tempoChamado = "";
      this.resolucao = "";
      this.cadastroContextoSistemaId = "";
      this.cadastroSistemasRelacionados = [];
    }
    if (!this.data) {
      this.data = this.getToday();
    }
  }

  async onEmpresaChange(empresaId: string) {
    this.iniciarCarregamentoFuncionariosFormulario(empresaId);

    if (empresaId === "__nova_empresa__") {
      this.runInZone(() => {
        this.empresaId = "";
        this.carregandoFuncionariosFormulario = false;
        this.forcarAtualizacaoFormulario();
      });
      await this.router.navigate(["/empresas"]);
      return;
    }

    if (!empresaId) {
      this.finalizarCarregamentoFuncionariosFormulario([]);
      return;
    }

    await this.carregarFuncionariosFormulario(empresaId);
  }

  async salvar() {
    if (this.salvandoCadastro) return;
    const motivo = this.motivo.trim();
    const empresaId = this.empresaId;
    const empresa = this.getEmpresaNomeById(empresaId);
    const funcionarioId = this.funcionarioId;
    const funcionario = this.getFuncionarioNomeById(funcionarioId, this.funcionariosFormulario);
    const data = this.data;
    const tempoAtendimentoMinutos = this.shouldShowTempoCampoCadastro()
      ? this.getTempoChamadoMinutos(this.tempoChamado)
      : null;
    const resolucao = this.resolucao.trim();
    const contextoSistemaId = this.cadastroContextoSistemaId.trim();
    const sistemasRelacionados = this.sanitizeSistemaIds(
      this.cadastroSistemasRelacionados,
      contextoSistemaId,
      empresaId
    );

    if (!motivo || !empresaId || !empresa || !funcionarioId || !funcionario || !data) {
      this.toast.show("Preencha motivo, empresa, funcionário e data.", "error");
      return;
    }

    if (this.modoCadastro === "antigo" && !resolucao) {
      this.toast.show("Informe como foi resolvido.", "error");
      return;
    }

    if (this.modoCadastro === "antigo" && !contextoSistemaId) {
      this.toast.show("Selecione o sistema do problema.", "error");
      return;
    }

    if (tempoAtendimentoMinutos === undefined) {
      return;
    }

    this.salvandoCadastro = true;
    try {
      if (this.modoCadastro === "novo") {
        await this.chamadosService.addChamadoNovo({
          motivo,
          empresaId,
          empresa,
          funcionarioId,
          funcionario,
          data,
          tempoAtendimentoMinutos
        });
      } else {
        await this.chamadosService.addChamadoAntigo({
          motivo,
          empresaId,
          empresa,
          funcionarioId,
          funcionario,
          data,
          resolucao,
          contextoSistemaId,
          sistemasRelacionados,
          tempoAtendimentoMinutos
        });
      }
      this.runInZone(() => {
        this.toast.show("Chamado salvo com sucesso.", "success");
        this.resetFormularioCadastro();
        this.criandoChamado = false;
      });
    } catch (err: any) {
      this.toast.show(`Erro ao salvar: ${err.message}`, "error");
    } finally {
      this.salvandoCadastro = false;
      this.cdr.markForCheck();
    }
  }

  async abrirModalFinalizar(item: AbertoItemView) {
    this.finalizarId = item.id ?? null;
    this.finalizarEmpresaId = item.empresaId || this.getEmpresaIdByNome(item.empresa || "");
    this.finalizarEmpresaNomeOriginal = item.empresa || "";
    this.finalizarFuncionarioId = item.funcionarioId || "";
    this.finalizarFuncionarioNomeOriginal = item.funcionario || "";
    this.finalizarOrigem = item.origem === "whatsapp" ? "whatsapp" : "manual";
    this.motivoFinalizar = this.finalizarOrigem === "whatsapp" ? item.motivo || "" : "";
    this.resolucaoFinalizar = "";
    this.finalizarContextoSistemaId = "";
    this.finalizarSistemasRelacionados = [];
    this.finalizarFuncionarios = [];
    this.finalizarCarregandoFuncionarios = false;
    this.modalAberto = true;

    if (this.finalizarEmpresaId) {
      await this.carregarFuncionariosFinalizacao(this.finalizarEmpresaId);
      if (!this.finalizarFuncionarioId && this.finalizarFuncionarioNomeOriginal) {
        this.runInZone(() => {
          this.finalizarFuncionarioId =
            this.finalizarFuncionarios.find(
              (funcionario) =>
                funcionario.nomeFuncionario === this.finalizarFuncionarioNomeOriginal
            )?.id || "";
          this.forcarAtualizacaoFormulario();
        });
      }
    }
  }

  cancelarModal() {
    this.modalAberto = false;
    this.finalizarId = null;
    this.finalizarEmpresaId = "";
    this.finalizarEmpresaNomeOriginal = "";
    this.finalizarFuncionarioId = "";
    this.finalizarFuncionarioNomeOriginal = "";
    this.finalizarOrigem = "manual";
    this.motivoFinalizar = "";
    this.resolucaoFinalizar = "";
    this.finalizarContextoSistemaId = "";
    this.finalizarSistemasRelacionados = [];
    this.finalizarFuncionarios = [];
    this.finalizarCarregandoFuncionarios = false;
  }

  async onFinalizarEmpresaChange(empresaId: string) {
    this.iniciarCarregamentoFuncionariosFinalizacao(empresaId);

    if (!empresaId) {
      this.finalizarCarregamentoFuncionariosFinalizacao([]);
      return;
    }

    await this.carregarFuncionariosFinalizacao(empresaId);
  }

  async confirmarFinalizacao() {
    const resolucao = this.resolucaoFinalizar.trim();
    const motivo = this.motivoFinalizar.trim();
    const empresaId = this.finalizarEmpresaId.trim();
    const funcionarioId = this.finalizarFuncionarioId.trim();
    const empresa = this.getEmpresaNomeById(empresaId);
    const funcionario = this.getFuncionarioNomeById(
      funcionarioId,
      this.finalizarFuncionarios
    );
    const contextoSistemaId = empresaId ? this.finalizarContextoSistemaId.trim() : "";
    const sistemasRelacionados = this.sanitizeSistemaIds(
      this.finalizarSistemasRelacionados,
      contextoSistemaId,
      empresaId
    );

    if (this.finalizarOrigem === "whatsapp" && !motivo) {
      this.toast.show("Informe o motivo do chamado.", "error");
      return;
    }

    if (!resolucao) {
      this.toast.show("Informe como foi resolvido.", "error");
      return;
    }

    const possuiVinculoParcial = (!!empresaId && !funcionarioId) || (!empresaId && !!funcionarioId);
    if (
      possuiVinculoParcial ||
      (!!empresaId && !empresa) ||
      (!!funcionarioId && !funcionario)
    ) {
      this.toast.show(
        "Selecione empresa e funcionário para vincular o chamado ou finalize como número desconhecido.",
        "error"
      );
      return;
    }

    if (empresaId && !contextoSistemaId) {
      this.toast.show("Selecione o sistema do problema.", "error");
      return;
    }

    if (!this.finalizarId) return;

    try {
      const payload: {
        resolucao: string;
        motivo?: string;
        contextoSistemaId: string;
        sistemasRelacionados?: string[];
        empresaId?: string;
        empresa?: string;
        funcionarioId?: string;
        funcionario?: string;
      } = {
        resolucao,
        motivo: this.finalizarOrigem === "whatsapp" ? motivo : undefined,
        contextoSistemaId,
        sistemasRelacionados
      };

      if (empresaId && empresa && funcionarioId && funcionario) {
        payload.empresaId = empresaId;
        payload.empresa = empresa;
        payload.funcionarioId = funcionarioId;
        payload.funcionario = funcionario;
      }

      await this.chamadosService.finalizarChamado(this.finalizarId, payload);
      this.runInZone(() => {
        this.toast.show("Chamado finalizado.", "success");
        this.cancelarModal();
      });
    } catch (err: any) {
      this.toast.show(`Erro ao finalizar: ${err.message}`, "error");
    }
  }
                                   
  async abrirModalEditar(item: AbertoItemView) {
    this.editando = true;
    this.editId = item.id ?? null;
    this.editMotivo = item.motivo || "";
    this.editData = item.data || "";
    const tempoAtendimentoMinutos = this.getTempoAtendimentoMinutos(item);
    this.editTempoNaoRegistrado = tempoAtendimentoMinutos == null;
    this.editTempoChamado = tempoAtendimentoMinutos == null
      ? ""
      : this.formatTempoChamado(tempoAtendimentoMinutos);
    this.editTipoCadastro = item.tipoCadastro === "antigo" ? "antigo" : "novo";
    this.editResolucao = item.resolucao || "";
    this.editStatus = item.status;
    this.editUsaEmpresa = this.isChamadoEmpresa(item);
    this.editClienteNomeOriginal = this.editUsaEmpresa ? "" : item.principalLabel;
    this.editEmpresaId = "";
    this.editEmpresaNomeOriginal = "";
    this.editFuncionarioId = "";
    this.editFuncionarioNomeOriginal = "";
    this.editFuncionarios = [];
    this.forcarAtualizacaoFormulario();

    this.editEmpresaId = item.empresaId || this.getEmpresaIdByNome(item.empresa || "");
    this.editEmpresaNomeOriginal = item.empresa || "";
    this.editFuncionarioId = item.funcionarioId || "";
    this.editFuncionarioNomeOriginal = item.funcionario || "";
    this.editContextoSistemaId = item.contextoSistemaId || "";
    this.editSistemasRelacionados = this.sanitizeSistemaIds(
      item.sistemasRelacionados,
      item.contextoSistemaId,
      this.editEmpresaId
    );
    if (this.editEmpresaId) {
      await this.carregarFuncionariosEdicao(this.editEmpresaId);
      if (!this.editFuncionarioId && this.editFuncionarioNomeOriginal) {
        this.runInZone(() => {
          this.editFuncionarioId =
            this.editFuncionarios.find(
              (funcionario) => funcionario.nomeFuncionario === this.editFuncionarioNomeOriginal
            )?.id || "";
          this.forcarAtualizacaoFormulario();
        });
      }
    }

    this.forcarAtualizacaoFormulario();
  }

  cancelarEdicao() {
    this.editando = false;
    this.editId = null;
    this.editMotivo = "";
    this.editData = "";
    this.editTempoChamado = "";
    this.editTempoNaoRegistrado = false;
    this.editTipoCadastro = "novo";
    this.editResolucao = "";
    this.editClienteNomeOriginal = "";
    this.editEmpresaId = "";
    this.editEmpresaNomeOriginal = "";
    this.editFuncionarioId = "";
    this.editFuncionarioNomeOriginal = "";
    this.editContextoSistemaId = "";
    this.editSistemasRelacionados = [];
    this.editFuncionarios = [];
    this.editUsaEmpresa = false;
  }

  async onEditEmpresaChange(empresaId: string) {
    this.iniciarCarregamentoFuncionariosEdicao(empresaId);

    if (!empresaId) {
      this.finalizarCarregamentoFuncionariosEdicao([]);
      return;
    }

    await this.carregarFuncionariosEdicao(empresaId);
  }

  async salvarEdicao() {
    if (!this.editId) return;
    const motivo = this.editMotivo.trim();
    const data = this.editData;
    const permiteEdicaoManualTempo = this.canEditarTempoManualmente();
    const tempoAtendimentoMinutos = !permiteEdicaoManualTempo
      ? undefined
      : this.editTempoNaoRegistrado
        ? undefined
        : this.getTempoChamadoMinutos(this.editTempoChamado);
    const resolucao = this.editResolucao.trim();
    const empresa = this.getEmpresaNomeById(this.editEmpresaId) || this.editEmpresaNomeOriginal;
    const funcionario =
      this.getFuncionarioNomeById(this.editFuncionarioId, this.editFuncionarios) ||
      this.editFuncionarioNomeOriginal;

    if (!motivo || !data || !this.editEmpresaId || !empresa || !this.editFuncionarioId || !funcionario) {
      this.toast.show("Preencha motivo, empresa, funcionário e data.", "error");
      return;
    }
    if (this.editStatus === "concluido" && !resolucao) {
      this.toast.show("Informe como foi resolvido.", "error");
      return;
    }
    if (
      permiteEdicaoManualTempo &&
      tempoAtendimentoMinutos === undefined &&
      !this.editTempoNaoRegistrado
    ) {
      return;
    }

    try {
      const payload: Partial<Chamado> = {
        motivo,
        data,
        empresa,
        empresaId: this.editEmpresaId,
        funcionario,
        funcionarioId: this.editFuncionarioId
      };
      if (this.editUsaEmpresa) {
        payload.cliente = empresa;
        payload.clienteNome = empresa;
      }
      if (permiteEdicaoManualTempo && !this.editTempoNaoRegistrado) {
        payload.tempoAtendimento = tempoAtendimentoMinutos ?? null;
        payload.tempoAtendimentoMinutos = tempoAtendimentoMinutos ?? null;
      }
      if (this.editStatus === "concluido") {
        payload.resolucao = resolucao;
        payload.contextoSistemaId = this.editContextoSistemaId.trim();
        payload.sistemasRelacionados = this.sanitizeSistemaIds(
          this.editSistemasRelacionados,
          this.editContextoSistemaId,
          this.editEmpresaId
        );
      }
      await this.chamadosService.updateChamado(this.editId, payload);
      this.runInZone(() => {
        this.toast.show("Chamado atualizado.", "success");
        this.cancelarEdicao();
      });
    } catch (err: any) {
      this.toast.show(`Erro ao atualizar: ${err.message}`, "error");
    }
  }

  solicitarPausaAtendimento(item: AbertoItemView, dialog: HTMLDialogElement) {
    if (item.pausaAtendimentoDesde) {
      void this.alterarPausaAtendimento(item, "retomar");
      return;
    }
    this.abrirMotivosPausa(item, dialog);
  }

  abrirMotivosPausa(item: AbertoItemView, dialog: HTMLDialogElement) {
    this.chamadoParaPausar = item;
    dialog.showModal();
  }

  confirmarPausaAtendimento(dialog: HTMLDialogElement, motivo: MotivoPausaAtendimento | null) {
    const item = this.chamadoParaPausar;
    dialog.close();
    if (item) {
      const acao = item.pausaAtendimentoDesde ? "alterar motivo" : "pausar";
      void this.alterarPausaAtendimento(item, acao, motivo);
    }
  }

  private async alterarPausaAtendimento(
    item: Chamado,
    acao: "pausar" | "retomar" | "alterar motivo",
    motivo: MotivoPausaAtendimento | null = null
  ) {
    const id = item.id;
    if (!id || this.alterandoPausa.has(id)) return;

    this.alterandoPausa.add(id);
    try {
      if (acao === "alterar motivo") {
        if (!item.pausaAtendimentoDesde) return;
        const alterado = await this.chamadosService.alterarMotivoPausaAtendimento(
          id, item.pausaAtendimentoDesde, motivo
        );
        if (alterado) this.toast.show("Motivo da pausa atualizado.", "success");
        return;
      }
      const pausar = acao === "pausar";
      const alterado = await this.chamadosService.alterarPausaAtendimento(id, pausar, motivo);
      if (alterado) {
        const mensagem = motivo
          ? `Tempo pausado. ${this.rotulosMotivoPausa[motivo]}.`
          : pausar ? "Tempo pausado." : "Contagem retomada.";
        this.toast.show(mensagem, "success");
      }
    } catch (error) {
      const mensagem = error instanceof Error ? error.message : "Tente novamente.";
      const operacao = acao === "alterar motivo" ? "alterar o motivo da pausa" : `${acao} o chamado`;
      this.toast.show(`Não foi possível ${operacao}. ${mensagem}`, "error");
    } finally {
      this.alterandoPausa.delete(id);
      this.cdr.markForCheck();
    }
  }

  async alternarPausaGeral(pausar: boolean) {
    if (this.alterandoPausaGeral) return;
    this.alterandoPausaGeral = true;
    try {
      await this.chamadosService.alterarPausaGeral(pausar);
      this.toast.show(pausar ? "Pausa geral ativada." : "Pausa geral encerrada.", "success");
    } catch (error) {
      const mensagem = error instanceof Error ? error.message : "Tente novamente.";
      this.toast.show(`Não foi possível alterar a pausa geral. ${mensagem}`, "error");
    } finally {
      this.alterandoPausaGeral = false;
      this.cdr.markForCheck();
    }
  }

  async excluirChamado(item: Chamado) {
    if (!item.id) return;
    const ok = window.confirm("Tem certeza que deseja excluir este chamado?");
    if (!ok) return;
    try {
      await this.chamadosService.deleteChamado(item.id);
      this.toast.show("Chamado excluído.", "success");
    } catch (err: any) {
      this.toast.show(`Erro ao excluir: ${err.message}`, "error");
    }
  }

  atualizarControlesFila(alteracoes: Partial<ControlesFila>) {
    this.controlesFilaSubject.next({ ...this.controlesFilaSubject.value, ...alteracoes });
  }

  rastrearChamado(_: number, item: Chamado) {
    return item.id ?? item;
  }

  formatarCronometro(item: Chamado, agora: number, pausaGeral: PausaGeralChamados): string {
    const inicio = (item.dataInicioAtendimento ?? item.criadoEm)?.toMillis();
    if (inicio === undefined || !Number.isFinite(inicio)) return "—";

    return this.formatarDuracao(tempoAtivoChamadoMs(item, inicio, pausaGeral, agora));
  }

  formatarDuracao(duracaoMs: number): string {
    const segundos = Math.floor(Math.max(0, duracaoMs) / 1000);
    const horas = Math.floor(segundos / 3600);
    const minutos = Math.floor(segundos / 60) % 60;
    return [horas, minutos, segundos % 60].map((parte) => String(parte).padStart(2, "0")).join(":");
  }

  private buildViewModel(
    chamadosState: DataState<Chamado[]>,
    clientesState: DataState<Cliente[]>,
    empresasState: DataState<Empresa[]>,
    sistemasState: DataState<Sistema[]>,
    controlesFila: ControlesFila,
    pausaGeralState: DataState<PausaGeralChamados>
  ): AbertosViewModel {
    const clientes = this.sortClientes(clientesState.data);
    const clientesMap = new Map(
      clientes.filter((item) => !!item.id).map((item) => [item.id as string, item])
    );
    const empresas = this.sortEmpresas(empresasState.data);
    const empresasMap = new Map(
      empresas.filter((item) => !!item.id).map((item) => [item.id as string, item])
    );
    const abertos = this.sortByDataDesc(
      chamadosState.data.filter((item) => item.status === "aberto")
    ).map((item) => this.buildAbertoItemView(item, clientesMap, empresasMap));
    const busca = this.normalizarBuscaFila(controlesFila.busca.trim());
    const pausaGeral = pausaGeralState.data;
    const estaPausado = (item: Chamado) => Boolean(pausaGeral.iniciadaEm || item.pausaAtendimentoDesde);
    const aguardandoCliente = (item: AbertoItemView) =>
      item.motivoPausaAtendimento === "aguardando_cliente" && item.aguardandoDesde !== null;
    const pausados = abertos.filter(estaPausado).length;
    const chamadosVisiveis = abertos.filter((item) => {
      if (controlesFila.filtro === "aguardando-cliente" && !aguardandoCliente(item)) return false;
      if (controlesFila.filtro === "pausados" && !estaPausado(item)) return false;
      if (controlesFila.filtro === "em-atendimento" && estaPausado(item)) return false;
      return !busca || this.normalizarBuscaFila(
        [item.principalLabel, item.secondaryLabel, item.motivo, item.telefoneOrigem].join(" ")
      ).includes(busca);
    });
    if (controlesFila.ordem === "antigos") chamadosVisiveis.reverse();

    const sistemas = this.sortSistemas(sistemasState.data)
      .filter((item): item is SistemaOptionView => !!item.id)
      .map((item) => ({
        ...item,
        id: item.id!
      }));

    return {
      carregando:
        chamadosState.status === "loading" ||
        clientesState.status === "loading" ||
        empresasState.status === "loading" ||
        sistemasState.status === "loading" ||
        (!this.somenteCadastroConcluido && pausaGeralState.status === "loading"),
      erro: chamadosState.error || clientesState.error || empresasState.error ||
        (this.somenteCadastroConcluido ? null : pausaGeralState.error),
      abertos,
      chamadosVisiveis,
      contagensFila: {
        todos: abertos.length,
        "em-atendimento": abertos.length - pausados,
        pausados,
        "aguardando-cliente": abertos.filter(aguardandoCliente).length
      },
      pausaGeral,
      controlesFila,
      clientes,
      empresas,
      sistemas,
      sistemasErro: sistemasState.error
    };
  }

  private normalizarBuscaFila(texto: string): string {
    return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  }

  private buildAbertoItemView(
    item: Chamado,
    clientesMap: Map<string, Cliente>,
    empresasMap: Map<string, Empresa>
  ): AbertoItemView {
    const principalLabel = this.getPrincipalLabel(item, clientesMap, empresasMap);
    return {
      ...item,
      principalLabel,
      secondaryLabel: item.funcionario || "",
      isLegacy: !this.isChamadoEmpresa(item),
      aguardandoDesde: item.motivoPausaAtendimento && this.rotulosMotivoPausa[item.motivoPausaAtendimento]
        ? item.pausaAtendimentoDesde?.toMillis() ?? null
        : null
    };
  }

  private isChamadoEmpresa(item: Chamado): boolean {
    return !!(item.empresaId || item.empresa || item.funcionarioId || item.funcionario);
  }

  private getPrincipalLabel(
    item: Chamado,
    clientesMap: Map<string, Cliente>,
    empresasMap: Map<string, Empresa>
  ): string {
    if (item.empresa) return item.empresa;
    if (item.empresaId) {
      const nomeEmpresa = empresasMap.get(item.empresaId)?.nomeEmpresa;
      if (nomeEmpresa) return nomeEmpresa;
    }
    if (item.clienteNome) return item.clienteNome;
    if (item.clienteId) {
      const nome = clientesMap.get(item.clienteId)?.nome;
      if (nome) return nome;
    }
    return item.cliente || "Cliente não informado";
  }

  private async carregarFuncionariosFormulario(empresaId: string) {
    try {
      const funcionarios = await this.empresasService.listFuncionarios(empresaId);
      this.finalizarCarregamentoFuncionariosFormulario(
        this.sortFuncionarios(funcionarios.filter((item) => item.ativo !== false))
      );
    } catch (err: any) {
      this.runInZone(() => {
        this.toast.show(`Erro ao carregar funcionários: ${err.message}`, "error");
        this.finalizarCarregamentoFuncionariosFormulario([]);
      });
    }
  }

  private async carregarFuncionariosFinalizacao(empresaId: string) {
    try {
      const funcionarios = await this.empresasService.listFuncionarios(empresaId);
      this.finalizarCarregamentoFuncionariosFinalizacao(
        this.sortFuncionarios(funcionarios.filter((item) => item.ativo !== false))
      );
    } catch (err: any) {
      this.runInZone(() => {
        this.toast.show(`Erro ao carregar funcionários: ${err.message}`, "error");
        this.finalizarCarregamentoFuncionariosFinalizacao([]);
      });
    }
  }

  private async carregarFuncionariosEdicao(empresaId: string) {
    try {
      const funcionarios = await this.empresasService.listFuncionarios(empresaId);
      this.finalizarCarregamentoFuncionariosEdicao(
        this.sortFuncionarios(funcionarios.filter((item) => item.ativo !== false))
      );
    } catch (err: any) {
      this.runInZone(() => {
        this.toast.show(`Erro ao carregar funcionários: ${err.message}`, "error");
        this.finalizarCarregamentoFuncionariosEdicao([]);
      });
    }
  }

  private getToday(): string {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
  }

  private resetFormularioCadastro() {
    this.modoCadastro = this.somenteCadastroConcluido ? "antigo" : "novo";
    this.motivo = "";
    this.empresaId = "";
    this.funcionarioId = "";
    this.data = this.getToday();
    this.tempoChamado = "";
    this.resolucao = "";
    this.cadastroContextoSistemaId = "";
    this.cadastroSistemasRelacionados = [];
    this.funcionariosFormulario = [];
    this.carregandoFuncionariosFormulario = false;
  }

  private sortByDataDesc(items: Chamado[]): Chamado[] {
    return [...items].sort((a, b) => {
      const dataCmp = (b.data || "").localeCompare(a.data || "");
      if (dataCmp !== 0) return dataCmp;
      const timeA = this.getTimestampMillis(a.criadoEm ?? a.concluidoEm);
      const timeB = this.getTimestampMillis(b.criadoEm ?? b.concluidoEm);
      return timeB - timeA;
    });
  }

  private getTimestampMillis(value?: Timestamp | null): number {
    if (value && typeof value.toDate === "function") {
      return value.toDate().getTime();
    }
    return 0;
  }

  private getTempoChamadoMinutos(value: string): number | null | undefined {
    const tempo = value.trim();
    if (!tempo) {
      return null;
    }

    const match = /^(\d{2}):([0-5]\d)$/.exec(tempo);
    if (!match) {
      this.toast.show("Informe o tempo do chamado no formato HH:mm.", "error");
      return undefined;
    }

    return Number(match[1]) * 60 + Number(match[2]);
  }

  private getTempoAtendimentoMinutos(item: Chamado): number | null {
    const valor = item.tempoAtendimentoMinutos ?? item.tempoAtendimento ?? null;
    return typeof valor === "number" && Number.isFinite(valor)
      ? Math.max(0, Math.floor(valor))
      : null;
  }

  private formatTempoChamado(minutos: number): string {
    const totalMinutos = Math.max(0, Math.floor(minutos));
    const horas = Math.floor(totalMinutos / 60);
    const minutosRestantes = totalMinutos % 60;
    return `${horas.toString().padStart(2, "0")}:${minutosRestantes.toString().padStart(2, "0")}`;
  }

  private sanitizeTempoChamadoInput(value: string): string {
    const digits = value.replace(/\D/g, "").slice(0, 4);
    if (digits.length <= 2) {
      return digits;
    }
    if (Number(digits[2]) > 5) {
      return digits.slice(0, 2);
    }
    return `${digits.slice(0, 2)}:${digits.slice(2)}`;
  }

  private getEmpresaNomeById(id: string): string {
    if (!id) return "";
    return this.empresasService.getEmpresasSnapshot().find((item) => item.id === id)?.nomeEmpresa ?? "";
  }

  private getEmpresaIdByNome(nomeEmpresa: string): string {
    return (
      this.empresasService.getEmpresasSnapshot().find((item) => item.nomeEmpresa === nomeEmpresa)?.id ??
      ""
    );
  }

  private getFuncionarioNomeById(id: string, funcionarios: Funcionario[]): string {
    if (!id) return "";
    return funcionarios.find((item) => item.id === id)?.nomeFuncionario ?? "";
  }

  getFuncionarioOptionLabel(funcionario: Funcionario): string {
    return funcionario.nomeFuncionario || "";
  }

  onTempoChamadoChange(value: string) {
    if (!this.shouldShowTempoCampoCadastro()) return;
    this.tempoChamado = this.sanitizeTempoChamadoInput(value);
  }

  onEditTempoChamadoChange(value: string) {
    if (!this.canEditarTempoManualmente() || this.editTempoNaoRegistrado) return;
    this.editTempoChamado = this.sanitizeTempoChamadoInput(value);
  }

  shouldShowTempoCampoCadastro(): boolean {
    return this.modoCadastro === "antigo";
  }

  canEditarTempoManualmente(): boolean {
    return this.editStatus === "concluido" && this.editTipoCadastro === "antigo";
  }

  private sortClientes(items: Cliente[]): Cliente[] {
    return [...items].sort((a, b) => (a.nome || "").localeCompare(b.nome || ""));
  }

  private sortEmpresas(items: Empresa[]): Empresa[] {
    return [...items].sort((a, b) =>
      (a.nomeEmpresa || "").localeCompare(b.nomeEmpresa || "")
    );
  }

  private sortFuncionarios(items: Funcionario[]): Funcionario[] {
    return [...items].sort((a, b) =>
      (a.nomeFuncionario || "").localeCompare(b.nomeFuncionario || "")
    );
  }

  private sortSistemas(items: Sistema[]): Sistema[] {
    return [...items].sort((a, b) => (a.nome || "").localeCompare(b.nome || "", "pt-BR"));
  }

  getSistemasEmpresaOptions(empresaId: string, sistemas: SistemaOptionView[]): SistemaOptionView[] {
    if (!empresaId) return [];

    const empresa = this.empresasService.getEmpresasSnapshot().find((item) => item.id === empresaId);
    const sistemaIds = this.sanitizeSistemaIds(empresa?.sistemas);
    if (sistemaIds.length === 0) return [];

    const sistemasMap = new Map(
      sistemas.filter((item) => !!item.id).map((item) => [item.id, item])
    );

    return sistemaIds
      .map((id) => sistemasMap.get(id) ?? null)
      .filter((item): item is SistemaOptionView => !!item);
  }

  getSistemasRelacionadosOptions(
    empresaId: string,
    sistemas: SistemaOptionView[],
    contextoSistemaId: string
  ): SistemaOptionView[] {
    const contexto = contextoSistemaId.trim();
    return this.getSistemasEmpresaOptions(empresaId, sistemas).filter((item) => item.id !== contexto);
  }

  isSistemaRelacionadoSelecionado(sistemaId: string, editando = false): boolean {
    const selecionados = editando ? this.editSistemasRelacionados : this.finalizarSistemasRelacionados;
    return selecionados.includes(sistemaId);
  }

  isCadastroSistemaRelacionadoSelecionado(sistemaId: string): boolean {
    return this.cadastroSistemasRelacionados.includes(sistemaId);
  }

  onCadastroContextoSistemaChange() {
    this.cadastroSistemasRelacionados = this.sanitizeSistemaIds(
      this.cadastroSistemasRelacionados,
      this.cadastroContextoSistemaId,
      this.empresaId
    );
  }

  onContextoSistemaChange(editando = false) {
    if (editando) {
      this.editSistemasRelacionados = this.sanitizeSistemaIds(
        this.editSistemasRelacionados,
        this.editContextoSistemaId,
        this.editEmpresaId
      );
      return;
    }

    this.finalizarSistemasRelacionados = this.sanitizeSistemaIds(
      this.finalizarSistemasRelacionados,
      this.finalizarContextoSistemaId,
      this.finalizarEmpresaId
    );
  }

  alternarSistemaRelacionado(
    sistemaId: string,
    selecionado: boolean,
    empresaId: string,
    editando = false
  ) {
    const atuais = editando ? this.editSistemasRelacionados : this.finalizarSistemasRelacionados;
    const contextoSistemaId = editando ? this.editContextoSistemaId : this.finalizarContextoSistemaId;
    const atualizados = selecionado
      ? [...atuais, sistemaId]
      : atuais.filter((item) => item !== sistemaId);
    const normalizados = this.sanitizeSistemaIds(atualizados, contextoSistemaId, empresaId);

    if (editando) {
      this.editSistemasRelacionados = normalizados;
      return;
    }

    this.finalizarSistemasRelacionados = normalizados;
  }

  alternarCadastroSistemaRelacionado(sistemaId: string, selecionado: boolean) {
    const atualizados = selecionado
      ? [...this.cadastroSistemasRelacionados, sistemaId]
      : this.cadastroSistemasRelacionados.filter((item) => item !== sistemaId);

    this.cadastroSistemasRelacionados = this.sanitizeSistemaIds(
      atualizados,
      this.cadastroContextoSistemaId,
      this.empresaId
    );
  }

  private sanitizeSistemaIds(
    value: unknown,
    contextoSistemaId = "",
    empresaId = ""
  ): string[] {
    if (!Array.isArray(value)) {
      return [];
    }

    const permitidos = new Set(this.getEmpresaSistemaIds(empresaId));
    const contexto = contextoSistemaId.trim();

    return [...new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter((item) => !!item && item !== contexto && (!empresaId || permitidos.has(item)))
    )];
  }

  private getEmpresaSistemaIds(empresaId: string): string[] {
    if (!empresaId) return [];

    const empresa = this.empresasService.getEmpresasSnapshot().find((item) => item.id === empresaId);
    if (!empresa?.sistemas || !Array.isArray(empresa.sistemas)) {
      return [];
    }

    return [...new Set(
      empresa.sistemas
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
    )];
  }

  private iniciarCarregamentoFuncionariosFormulario(empresaId: string) {
    this.runInZone(() => {
      this.empresaId = empresaId;
      this.funcionarioId = "";
      this.cadastroContextoSistemaId = "";
      this.cadastroSistemasRelacionados = [];
      this.funcionariosFormulario = [];
      this.funcionariosFormulario = [...this.funcionariosFormulario];
      this.carregandoFuncionariosFormulario = !!empresaId;
      this.forcarAtualizacaoFormulario();
    });
  }

  private iniciarCarregamentoFuncionariosFinalizacao(empresaId: string) {
    this.runInZone(() => {
      this.finalizarEmpresaId = empresaId;
      this.finalizarFuncionarioId = "";
      this.finalizarContextoSistemaId = "";
      this.finalizarSistemasRelacionados = [];
      this.finalizarFuncionarios = [];
      this.finalizarFuncionarios = [...this.finalizarFuncionarios];
      this.finalizarCarregandoFuncionarios = !!empresaId;
      this.forcarAtualizacaoFormulario();
    });
  }

  private finalizarCarregamentoFuncionariosFinalizacao(funcionarios: Funcionario[]) {
    this.runInZone(() => {
      this.finalizarFuncionarios = [];
      this.finalizarFuncionarios = [...funcionarios];
      this.finalizarCarregandoFuncionarios = false;
      this.forcarAtualizacaoFormulario();
    });
  }

  private finalizarCarregamentoFuncionariosFormulario(funcionarios: Funcionario[]) {
    this.runInZone(() => {
      this.funcionariosFormulario = [];
      this.funcionariosFormulario = [...funcionarios];
      this.carregandoFuncionariosFormulario = false;
      this.forcarAtualizacaoFormulario();
    });
  }

  private iniciarCarregamentoFuncionariosEdicao(empresaId: string) {
    this.runInZone(() => {
      this.editEmpresaId = empresaId;
      this.editFuncionarioId = "";
      this.editContextoSistemaId = "";
      this.editSistemasRelacionados = [];
      this.editFuncionarios = [];
      this.editFuncionarios = [...this.editFuncionarios];
      this.editCarregandoFuncionarios = !!empresaId;
      this.forcarAtualizacaoFormulario();
    });
  }

  private finalizarCarregamentoFuncionariosEdicao(funcionarios: Funcionario[]) {
    this.runInZone(() => {
      this.editFuncionarios = [];
      this.editFuncionarios = [...funcionarios];
      this.editCarregandoFuncionarios = false;
      this.forcarAtualizacaoFormulario();
    });
  }

  private forcarAtualizacaoFormulario() {
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }

  private runInZone<T>(callback: () => T): T {
    return NgZone.isInAngularZone() ? callback() : this.zone.run(callback);
  }
}
