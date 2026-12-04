import ExcelJS from "exceljs";

export type ColunaRelatorio = {
  key: string;
  label: string;
  align?: "left" | "right";
  width?: number;
};

export type PlanilhaRelatorio = {
  sheetName: string;
  columns: ColunaRelatorio[];
  rows: Record<string, string | number>[];
};

type OpcoesRelatorio = {
  titulo: string;
  tipo: "detalhado-chamados" | "tempo-por-empresa" | "ranking-empresas";
  nomeArquivo: string;
  totalChamados: number;
  totalEmpresas: number;
  tempoTotalMinutos: number | null;
};

const CORES = {
  "detalhado-chamados": { escura: "FF1E40AF", clara: "FFEFF6FF" },
  "tempo-por-empresa": { escura: "FF11645D", clara: "FFEAF8F5" },
  "ranking-empresas": { escura: "FF805017", clara: "FFFFF5E4" }
};

export function montarPlanilhaRelatorio(dados: PlanilhaRelatorio, opcoes: OpcoesRelatorio) {
  const workbook = new ExcelJS.Workbook();
  const linhaCabecalho = 4;
  const colunas = dados.columns.length;
  const cores = CORES[opcoes.tipo];
  const sheet = workbook.addWorksheet(dados.sheetName, {
    properties: { tabColor: { argb: cores.escura } },
    views: [{ state: "frozen", ySplit: linhaCabecalho, showGridLines: false }]
  });
  sheet.columns = dados.columns.map((coluna) => {
    const tamanho = dados.rows.reduce((max, row) =>
      Math.max(max, String(row[coluna.key] ?? "").length), coluna.label.length);
    return { width: Math.min(46, Math.max(coluna.width ?? 14, tamanho + 4)) };
  });

  function faixa(linha: number, titulo: string, fundo: string, texto: string, tamanho: number) {
    sheet.mergeCells(linha, 1, linha, colunas);
    const cell = sheet.getCell(linha, 1);
    cell.value = titulo;
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fundo } };
    cell.font = { name: "Calibri", size: tamanho, bold: true, color: { argb: texto } };
    cell.alignment = { horizontal: "left", vertical: "middle", indent: 1 };
  }

  faixa(1, opcoes.titulo, cores.escura, "FFFFFFFF", 18);
  sheet.getRow(1).height = 38;
  faixa(2, `${opcoes.totalChamados} chamados   ·   ${opcoes.totalEmpresas} empresas`, cores.clara, cores.escura, 11);
  sheet.getRow(2).height = 24;

  const cabecalho = sheet.getRow(linhaCabecalho);
  cabecalho.values = dados.columns.map((coluna) => coluna.label);
  cabecalho.height = 32;
  cabecalho.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: cores.escura } };
    cell.font = { name: "Calibri", bold: true, color: { argb: "FFFFFFFF" } };
    cell.alignment = { vertical: "middle", wrapText: true, indent: 1 };
  });

  dados.rows.forEach((dadosLinha, index) => {
    const linha = sheet.addRow(dados.columns.map((coluna) => dadosLinha[coluna.key] ?? ""));
    const destaque = opcoes.tipo === "ranking-empresas" && index < 3;
    let linhasTexto = 1;
    linha.eachCell({ includeEmpty: true }, (cell, numeroColuna) => {
      const coluna = dados.columns[numeroColuna - 1];
      const largura = sheet.getColumn(numeroColuna).width ?? 14;
      const fundo = destaque ? cores.clara : index % 2 === 0 ? "FFFFFFFF" : "FFF4F7FB";
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fundo } };
      cell.font = { name: "Calibri", color: { argb: "FF17233D" }, bold: destaque };
      cell.alignment = { horizontal: coluna.align ?? "left", vertical: "middle", wrapText: true, indent: 1 };
      const texto = String(cell.value ?? "");
      const estimativa = texto.split(/\r?\n/).reduce((total, parte) =>
        total + Math.max(1, Math.ceil(parte.length / (largura - 3))), 0);
      linhasTexto = Math.max(linhasTexto, estimativa);
    });
    linha.height = Math.min(409, Math.max(23, linhasTexto * 15 + 8));
  });

  const ultimaLinha = linhaCabecalho + dados.rows.length;
  sheet.autoFilter = { from: { row: linhaCabecalho, column: 1 }, to: { row: ultimaLinha, column: colunas } };
  if (opcoes.tipo === "detalhado-chamados") {
    const linhaTotal = ultimaLinha + 2;
    faixa(linhaTotal, "Total de horas de atendimento", cores.clara, cores.escura, 12);
    faixa(linhaTotal + 1, "Sem tempo registrado", cores.clara, cores.escura, 15);
    sheet.getRow(linhaTotal).height = 24;
    sheet.getRow(linhaTotal + 1).height = 30;
    if (opcoes.tempoTotalMinutos !== null) {
      const total = sheet.getCell(linhaTotal + 1, 1);
      total.value = opcoes.tempoTotalMinutos / 1440;
      total.numFmt = "[h]:mm";
    }
  }

  return workbook;
}

export async function exportarPlanilhaRelatorio(dados: PlanilhaRelatorio, opcoes: OpcoesRelatorio) {
  const buffer = await montarPlanilhaRelatorio(dados, opcoes).xlsx.writeBuffer();
  const arquivo = new Blob([buffer as ArrayBuffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  });
  const url = URL.createObjectURL(arquivo);
  const link = document.createElement("a");
  link.href = url;
  link.download = opcoes.nomeArquivo;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
