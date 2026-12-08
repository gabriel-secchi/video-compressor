import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile } from '@ffmpeg/util';

const ffmpeg = new FFmpeg();

ffmpeg.on("progress", ({ progress }: { progress: number }) => {
  updatePercent(progress);
});

//to activate ffmpeg logs
//ffmpeg.on("log", ({ type, message }) => {
//  console.log(`[FFmpeg ${type}] ${message}`);
//});

const fileInput = document.getElementById("videoInput") as HTMLInputElement;
const videoButton = document.getElementById("videoButton") as HTMLButtonElement;
const dropZone = document.getElementById("dropZone") as HTMLDivElement;
const panelStatus = document.getElementById("statusText") as HTMLDivElement;
const loader = document.getElementById("progressBar") as HTMLDivElement;

let isCompressing = false;

videoButton?.addEventListener("click", async () => {
  fileInput?.click();
});

fileInput?.addEventListener("change", async () => {
  const file = fileInput.files?.[0];

  if (!file) {
    panelStatus.textContent = "primeiro escolha um arquivo";
    return;
  }

  await compressVideo(file);
});

// Arrastar e soltar: mesma validação e mesmo fluxo da seleção pelo botão.
let dragCounter = 0;

dropZone?.addEventListener("dragenter", (event) => {
  event.preventDefault();
  if (isCompressing) return;
  dragCounter++;
  dropZone.classList.add("drag-over");
});

dropZone?.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = isCompressing ? "none" : "copy";
  }
});

dropZone?.addEventListener("dragleave", (event) => {
  event.preventDefault();
  dragCounter = Math.max(0, dragCounter - 1);
  if (dragCounter === 0) {
    dropZone.classList.remove("drag-over");
  }
});

dropZone?.addEventListener("drop", async (event) => {
  event.preventDefault();
  dragCounter = 0;
  dropZone.classList.remove("drag-over");

  if (isCompressing) return;

  const files = Array.from(event.dataTransfer?.files ?? []);
  const file = files.find(isVideoFile);

  if (!file) {
    panelStatus.textContent = "selecione um arquivo de vídeo válido";
    return;
  }

  await compressVideo(file);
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

async function compressVideo(file: File) {
  if (isCompressing) return;

  try {
    isCompressing = true;
    videoButton.disabled = true;
    if (loader) loader.style.width = "0%";
    panelStatus.textContent = "carregando FFmpeg";
    await ffmpeg.load({
      coreURL: chrome.runtime.getURL('ffmpeg-core/ffmpeg-core.js'),
      wasmURL: chrome.runtime.getURL('ffmpeg-core/ffmpeg-core.wasm')
    });

    const data = await fetchFile(file);
    const INPUT_FILE = "input.mp4";
    const OUTPUT_FILE = "output.mp4";

    await ffmpeg.writeFile(INPUT_FILE, data);

    //-preset [ultrafast, superfast, fast, medium, slow]
    //-crf quanto menor o valor maior arquivo e maior qualidade de 0 até 50
    await ffmpeg.exec([
      '-i', INPUT_FILE,
      //'-vf', 'fps=30,scale=1080:-1',
      '-vcodec', 'libx264',
      '-crf', '28',
      '-preset', 'veryfast',
      //'-vsync', 'vfr',
      OUTPUT_FILE
    ]);

    const output = await ffmpeg.readFile(OUTPUT_FILE);
    const blob = new Blob([output], { type: 'video/mp4' });
    const url = URL.createObjectURL(blob);

    const fileNameOutput = buildFileNameOutput(file.name);

    const a = document.createElement('a');
    a.href = url;
    a.download = fileNameOutput;
    a.click();

    panelStatus.textContent = "compressao concluída!";
  }
  catch (err) {
    console.error(err);
    panelStatus.textContent = "Erro na compressão.";
  }
  finally {
    fileInput.value = "";
    videoButton.disabled = false;
    isCompressing = false;
  }
}

function updatePercent(ratio: number) {
  const percent = Math.round(ratio * 100);
  panelStatus.textContent = `comprimindo vídeo: ${percent}%`;
  if (loader) {
    loader.style.width = percent + "%";
  }
}

function buildFileNameOutput(fileName: string) {
  const parts = fileName.split('.');
  const extension = parts.pop();
  const name = parts.join(".");
  const resultName = `${name}_compressed.${extension}`;
  return resultName;
}
