import { CommonModule } from "@angular/common";
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostListener
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NavigationEnd, Router, RouterOutlet } from "@angular/router";
import { User } from "firebase/auth";
import { filter, map, Observable, startWith, tap } from "rxjs";
import { AuthService } from "../services/auth.service";
import { ToastService } from "../services/toast.service";
import { HeaderComponent } from "./header/header.component";
import { SidebarComponent } from "./sidebar/sidebar.component";

type ToastViewModel = {
  type: "success" | "error" | "info" | "warning";
  message: string;
};

@Component({
  selector: "app-layout",
  standalone: true,
  imports: [CommonModule, RouterOutlet, SidebarComponent, HeaderComponent],
  templateUrl: "./layout.component.html",
  styleUrl: "./layout.component.css",
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class LayoutComponent {
  toast$!: Observable<ToastViewModel | null>;
  user$!: Observable<User | null>;
  readonly pageTitle$: Observable<string>;

  sidebarOpen = true;
  mobileMode = false;
  private saindo = false;

  private readonly titleByRoute: Record<string, string> = {
    dashboard: "Dashboard",
    abertos: "Chamados",
    afazer: "A fazer",
    conexao: "Conexão",
    anotacoes: "Anotações",
    concluidos: "Chamados",
    empresas: "Empresas",
    relatorios: "Relatórios",
    sistemas: "Sistemas"
  };

  constructor(
    private readonly toast: ToastService,
    private readonly auth: AuthService,
    private readonly router: Router,
    private readonly cdr: ChangeDetectorRef,
    private readonly host: ElementRef<HTMLElement>
  ) {
    this.toast$ = this.toast.toast$ as Observable<ToastViewModel | null>;
    this.user$ = this.auth.authState$;
    this.auth.authViewState$
      .pipe(
        filter((state) => state.status === "unauthenticated"),
        takeUntilDestroyed()
      )
      .subscribe(() => {
        if (this.saindo) return;
        void this.router.navigate(["/login"], {
          queryParams: { returnUrl: this.router.url, sessao: "encerrada" },
          replaceUrl: true
        });
      });
    this.pageTitle$ = this.router.events
      .pipe(
        startWith(new NavigationEnd(0, this.router.url, this.router.url)),
        filter((event): event is NavigationEnd => event instanceof NavigationEnd),
        map((event) => event.urlAfterRedirects),
        tap((url) => {
          if (this.mobileMode) this.sidebarOpen = false;
          this.scrollChamadosParaTopo(url);
        }),
        map((url) => this.resolvePageTitle(url))
      );

    this.updateViewportState(window.innerWidth);
  }

  @HostListener("window:resize", ["$event"])
  onResize(event: UIEvent) {
    const width = (event.target as Window).innerWidth;
    this.updateViewportState(width);
  }

  toggleSidebar() {
    this.sidebarOpen = !this.sidebarOpen;
  }

  onRouteSelected() {
    if (this.mobileMode) this.sidebarOpen = false;
  }

  async sair() {
    if (this.saindo) return;
    this.saindo = true;
    try {
      await this.auth.signOut();
      await this.router.navigate(["/login"], { replaceUrl: true });
    } catch {
      this.toast.show("Não foi possível sair. Tente novamente.", "error");
    } finally {
      this.saindo = false;
    }
  }

  private updateViewportState(width: number) {
    const mobile = width <= 960;
    if (mobile === this.mobileMode) return;

    this.mobileMode = mobile;
    if (mobile) {
      this.sidebarOpen = false;
    }
    this.cdr.markForCheck();
  }

  private resolvePageTitle(url: string): string {
    const firstSegment = url.replace(/^\//, "").split("/")[0];
    return this.titleByRoute[firstSegment] ?? "Painel";
  }

  private scrollChamadosParaTopo(url: string) {
    const firstSegment = url.replace(/^\//, "").split("/")[0];
    if (firstSegment !== "abertos" && firstSegment !== "concluidos") return;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const target = this.host.nativeElement.querySelector<HTMLElement>(
          ".page-enter .page-section"
        );
        if (!target) return;

        const headerOffset = this.getHeaderOffset();
        const top = Math.max(0, target.getBoundingClientRect().top + window.scrollY - headerOffset);
        window.scrollTo({
          top,
          behavior: "smooth"
        });
      });
    });
  }

  private getHeaderOffset(): number {
    const topbar = this.host.nativeElement.querySelector<HTMLElement>(".topbar");
    return topbar ? topbar.offsetHeight + 16 : 0;
  }
}
