import { CommonModule } from "@angular/common";
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit } from "@angular/core";
import { EMPTY, switchMap, timeout } from "rxjs";
import {
  WhatsappConnectionService,
  WhatsappConnectionStatus,
  WhatsappConnectionState
} from "../../services/whatsapp-connection.service";

@Component({
  selector: "app-conexao",
  standalone: true,
  imports: [CommonModule],
  templateUrl: "./conexao.component.html",
  styleUrl: "./conexao.component.css",
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ConexaoComponent implements OnInit, OnDestroy {
  private readonly permissionDeniedMessage =
    "O Chrome bloqueou o acesso a apps e serviços neste dispositivo. Clique no ícone à esquerda do endereço do site, abra Configurações do site, mude Apps no dispositivo (rede de loopback) para Permitir e recarregue a página.";

  status: WhatsappConnectionStatus | null = null;
  estadoApi: "verificando" | "online" | "indisponivel" | "bloqueada" = "verificando";
  carregando = true;
  conectando = false;
  desconectando = false;
  private consultando = false;
  private destruido = false;
  private statusRequestId = 0;
  private localAccessAllowed = false;
  erro: string | null = null;

  private refreshTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly whatsappConnection: WhatsappConnectionService,
    private readonly cdr: ChangeDetectorRef
  ) {}

  async ngOnInit() {
    const permission = await this.whatsappConnection.getLocalNetworkPermission();
    if (this.destruido) return;
    if (permission === "granted") {
      this.localAccessAllowed = true;
      this.carregarStatus();
    } else {
      this.carregando = false;
      if (permission === "denied") this.estadoApi = "bloqueada";
      this.erro = permission === "denied"
        ? this.permissionDeniedMessage
        : "Clique em Atualizar para permitir que este site acesse a API local deste computador.";
      this.cdr.markForCheck();
    }
    this.refreshTimer = setInterval(() => {
      if (this.localAccessAllowed) this.carregarStatus(false);
    }, 5000);
  }

  ngOnDestroy() {
    this.destruido = true;
    this.statusRequestId++;
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
    }
  }

  carregarStatus(mostrarCarregando = true) {
    if (this.consultando || this.conectando || this.desconectando) return;
    this.consultando = true;
    const requestId = ++this.statusRequestId;
    let apiRespondeu = false;
    if (mostrarCarregando) {
      this.carregando = true;
    }

    this.whatsappConnection.checkAvailability().pipe(
      switchMap((available) => {
        if (requestId !== this.statusRequestId) return EMPTY;
        if (!available) {
          throw new Error("A API local não respondeu como esperado. Confira o processo no PM2 e a porta 3000.");
        }
        apiRespondeu = true;
        this.localAccessAllowed = true;
        return this.whatsappConnection.getStatus();
      }),
      timeout(8000)
    ).subscribe({
      next: (status) => {
        if (requestId !== this.statusRequestId) return;
        this.consultando = false;
        this.estadoApi = "online";
        this.status = status;
        this.erro = null;
        this.carregando = false;
        this.cdr.markForCheck();
      },
      error: (error) => this.mostrarErroStatus(error, requestId, apiRespondeu)
    });
  }

  conectar() {
    if (!this.status?.canConnect || this.conectando || this.desconectando) return;

    this.invalidarConsulta();
    this.conectando = true;
    this.erro = null;

    this.whatsappConnection.connect().subscribe({
      next: (status) => {
        if (this.destruido) return;
        this.status = status;
        this.conectando = false;
        this.cdr.markForCheck();
      },
      error: (error) => {
        if (this.destruido) return;
        this.erro = this.toErrorMessage(error);
        this.conectando = false;
        this.cdr.markForCheck();
      }
    });
  }

  desconectar() {
    if (this.desconectando || this.conectando || this.status?.connecting) return;
    this.invalidarConsulta();
    this.desconectando = true;
    this.erro = null;
    this.whatsappConnection.disconnect().subscribe({
      next: (status) => {
        if (this.destruido) return;
        this.status = status;
        this.desconectando = false;
        this.cdr.markForCheck();
      },
      error: (error) => {
        if (this.destruido) return;
        this.erro = this.toErrorMessage(error);
        this.desconectando = false;
        this.cdr.markForCheck();
      }
    });
  }

  private invalidarConsulta(): void {
    this.statusRequestId++;
    this.consultando = false;
    this.carregando = false;
  }

  getStatusLabel(status: WhatsappConnectionState | undefined): string {
    switch (status) {
      case "connected":
        return "Conectado";
      case "qr":
        return "Aguardando leitura";
      case "starting":
        return "Iniciando";
      case "disconnected":
        return "Desconectado";
      case "error":
        return "Erro";
      default:
        return "Verificando";
    }
  }

  getStatusClass(status: WhatsappConnectionState | undefined): string {
    switch (status) {
      case "connected":
        return "success";
      case "qr":
      case "starting":
        return "warning";
      case "disconnected":
      case "error":
        return "danger";
      default:
        return "neutral";
    }
  }

  private toErrorMessage(error: unknown, apiRespondeu = false): string {
    if (error instanceof Error && error.name === "TimeoutError") {
      return apiRespondeu
        ? "A API local respondeu, mas a consulta ao WhatsApp demorou. Clique em Atualizar para tentar novamente."
        : "A API local demorou para responder. Confira o processo no PM2 e a porta 3000.";
    }
    if (error instanceof TypeError) {
      return apiRespondeu
        ? "A API local respondeu, mas o status do WhatsApp ficou indisponível. Clique em Atualizar para tentar novamente."
        : "Não foi possível acessar a API local. Confira o PM2, a porta 3000 e a permissão de acesso à rede local no navegador.";
    }

    if (error instanceof Error && error.message) {
      return error.message;
    }

    return "Falha ao consultar a conexão.";
  }

  private async mostrarErroStatus(error: unknown, requestId: number, apiRespondeu: boolean) {
    const permission = await this.whatsappConnection.getLocalNetworkPermission();
    if (requestId !== this.statusRequestId) return;
    this.consultando = false;
    this.estadoApi = apiRespondeu ? "online" : permission === "denied" ? "bloqueada" : "indisponivel";
    this.status = null;
    this.erro = this.estadoApi === "bloqueada" ? this.permissionDeniedMessage : this.toErrorMessage(error, apiRespondeu);
    this.carregando = false;
    this.cdr.markForCheck();
  }
}
