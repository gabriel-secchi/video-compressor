import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile } from '@ffmpeg/util';

const fileInput = document.getElementById("videoInput") as HTMLInputElement;
const videoButton = document.getElementById("videoButton") as HTMLButtonElement;
const dropZone = document.getElementById("dropZone") as HTMLDivElement;
const jobsList = document.getElementById("jobsList") as HTMLDivElement;
const panelStatus = document.getElementById("statusText") as HTMLDivElement;

// Textos visíveis vêm de public/_locales/<idioma>/messages.json; o Chrome
// escolhe o idioma pela língua da interface e cai para o default_locale
// ("en") quando não há tradução para o idioma do usuário.
function t(key: string, substitutions?: string[]): string {
  return chrome.i18n.getMessage(key, substitutions);
}

function applyI18n() {
  const uiLocale = chrome.i18n.getMessage("@@ui_locale");
  if (uiLocale) {
    document.documentElement.lang = uiLocale.replace("_", "-");
  }
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((element) => {
    const message = t(element.dataset.i18n ?? "");
    if (message) {
      element.textContent = message;
    }
  });
}

applyI18n();

// Um vídeo por vez: o core multithread já divide a codificação desse vídeo
// entre vários núcleos, então jobs simultâneos só disputariam CPU e memória.
// A seleção continua múltipla; os demais vídeos aguardam na fila.
const MAX_CONCURRENT_JOBS = 1;

// Teto conservador de threads por vídeo: além disso o ganho do x264 cai e
// cada thread consome memória no WASM.
const MAX_THREADS = 4;

interface Job {
  file: File;
  statusElement: HTMLDivElement;
  progressBar: HTMLDivElement;
}

const waitingJobs: Job[] = [];
let activeJobs = 0;

videoButton?.addEventListener("click", () => {
  fileInput?.click();
});

fileInput?.addEventListener("change", () => {
  const files = Array.from(fileInput.files ?? []);
  // Limpa já para permitir selecionar os mesmos arquivos de novo depois.
  fileInput.value = "";

  if (files.length === 0) {
    panelStatus.textContent = t("chooseFileFirst");
    return;
  }

  addFiles(files);
});

// Arrastar e soltar: mesma validação e mesmo fluxo da seleção pelo botão.
// Os componentes de adicionar nunca são bloqueados por compressões em
// andamento: soltar outro vídeo só cria mais um job na lista.
let dragCounter = 0;

dropZone?.addEventListener("dragenter", (event) => {
  event.preventDefault();
  dragCounter++;
  dropZone.classList.add("drag-over");
});

dropZone?.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = "copy";
  }
});

dropZone?.addEventListener("dragleave", (event) => {
  event.preventDefault();
  dragCounter = Math.max(0, dragCounter - 1);
  if (dragCounter === 0) {
    dropZone.classList.remove("drag-over");
  }
});

dropZone?.addEventListener("drop", (event) => {
  event.preventDefault();
  dragCounter = 0;
  dropZone.classList.remove("drag-over");

  const files = Array.from(event.dataTransfer?.files ?? []);
  if (files.length === 0) {
    panelStatus.textContent = t("selectValidVideo");
    return;
  }

  addFiles(files);
});

// Evita que o navegador abra o arquivo se ele for solto fora da área.
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => event.preventDefault());

function isVideoFile(file: File): boolean {
  // Mesmo critério do accept="video/*" do input, com fallback por extensão
  // para arquivos cujo tipo MIME vem vazio (ex.: alguns .mkv).
  return file.type.startsWith("video/")
    || /\.(mp4|mov|mkv|webm|avi|m4v|wmv|flv|mpg|mpeg|3gp)$/i.test(file.name);
}

function addFiles(files: File[]) {
  for (const file of files) {
    const job = createJobItem(file);

    if (!isVideoFile(file)) {
      job.statusElement.textContent = t("invalidVideoFile");
      job.statusElement.classList.add("job-status-error");
      continue;
    }

    job.statusElement.textContent = t("waiting");
    waitingJobs.push(job);
  }

  updatePanelStatus();
  pumpQueue();
}

function createJobItem(file: File): Job {
  const item = document.createElement("div");
  item.className = "job-item";

  const name = document.createElement("div");
  name.className = "job-name";
  name.textContent = file.name;
  name.title = file.name;

  const progressContainer = document.createElement("div");
  progressContainer.className = "progress-container job-progress";

  const progressBar = document.createElement("div");
  progressBar.className = "progress-bar";
  progressContainer.appendChild(progressBar);

  const statusElement = document.createElement("div");
  statusElement.className = "status job-status";

  item.append(name, progressContainer, statusElement);
  jobsList?.appendChild(item);

  return { file, statusElement, progressBar };
}

function pumpQueue() {
  while (activeJobs < MAX_CONCURRENT_JOBS && waitingJobs.length > 0) {
    const job = waitingJobs.shift()!;
    activeJobs++;
    void runJob(job).finally(() => {
      activeJobs--;
      updatePanelStatus();
      pumpQueue();
    });
  }
  updatePanelStatus();
}

function updatePanelStatus() {
  if (activeJobs === 0 && waitingJobs.length === 0) {
    if (jobsList?.childElementCount) {
      panelStatus.textContent = t("readyForMore");
    }
    return;
  }

  panelStatus.textContent = waitingJobs.length > 0
    ? t("compressingCountWithWaiting", [String(activeJobs), String(waitingJobs.length)])
    : t("compressingCount", [String(activeJobs)]);
}

async function runJob(job: Job) {
  // Instância própria por job: o sistema de arquivos virtual dela é
  // isolado, então nomes iguais não colidem entre jobs da fila.
  const ffmpeg = new FFmpeg();

  const onProgress = ({ progress }: { progress: number }) => {
    const percent = Math.min(100, Math.max(0, Math.round(progress * 100)));
    job.progressBar.style.width = percent + "%";
    job.statusElement.textContent = t("compressingPercent", [String(percent)]);
  };
  ffmpeg.on("progress", onProgress);

  try {
    job.progressBar.style.width = "0%";
    job.statusElement.textContent = t("loadingFfmpeg");
    // O core multithread precisa de SharedArrayBuffer, liberado pelo
    // isolamento cross-origin declarado no manifest (COOP/COEP). Sem ele,
    // falha com mensagem clara em vez de travar no carregamento.
    if (!window.crossOriginIsolated || typeof SharedArrayBuffer === "undefined") {
      job.statusElement.textContent = t("multithreadUnavailable");
      job.statusElement.classList.add("job-status-error");
      return;
    }
    await ffmpeg.load({
      coreURL: chrome.runtime.getURL('ffmpeg-core/ffmpeg-core.js'),
      wasmURL: chrome.runtime.getURL('ffmpeg-core/ffmpeg-core.wasm'),
      workerURL: chrome.runtime.getURL('ffmpeg-core/ffmpeg-core.worker.js')
    });

    const data = await fetchFile(job.file);
    const INPUT_FILE = "input.mp4";
    const OUTPUT_FILE = "output.mp4";

    await ffmpeg.writeFile(INPUT_FILE, data);

    const threads = Math.min(MAX_THREADS, navigator.hardwareConcurrency || 1);

    //-preset [ultrafast, superfast, fast, medium, slow]
    //-crf quanto menor o valor maior arquivo e maior qualidade de 0 até 51
    const result = await ffmpeg.exec([
      '-i', INPUT_FILE,
      '-map_metadata', '-1',
      '-vcodec', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-crf', '28',
      '-preset', 'veryfast',
      '-threads', String(threads),
      '-c:a', 'aac',
      '-b:a', '96k',
      '-ac', '2',
      OUTPUT_FILE
    ]);
    if (result !== 0) {
      throw new Error(`FFmpeg exited with code ${result}`);
    }

    const output = await ffmpeg.readFile(OUTPUT_FILE);
    const blob = new Blob([output], { type: 'video/mp4' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = buildFileNameOutput(job.file.name);
    a.click();
    // Revoga depois do clique para não vazar a URL do blob.
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    job.progressBar.style.width = "100%";
    job.statusElement.textContent = t("compressionComplete");
  }
  catch (err) {
    console.error(err);
    job.statusElement.textContent = t("compressionError");
    job.statusElement.classList.add("job-status-error");
  }
  finally {
    ffmpeg.off("progress", onProgress);
    // Encerra o worker e libera a memória do core WASM deste job.
    ffmpeg.terminate();
  }
}

function buildFileNameOutput(fileName: string) {
  const parts = fileName.split('.');
  const extension = parts.pop();
  const name = parts.join(".");
  const resultName = `${name}_compressed.${extension}`;
  return resultName;
}
