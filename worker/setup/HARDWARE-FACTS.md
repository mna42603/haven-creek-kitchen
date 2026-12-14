# Desktop facts needed before installing (owner questions)

The target is the family Windows desktop. Nothing has been installed or run on it. `setup-windows.ps1 -ReportOnly` collects these facts locally into `hardware-facts.json` without installing anything or using the network. Answers typed by hand work too.

| # | Question | Why it matters |
|---|---|---|
| 1 | **GPU model and VRAM** (for example "NVIDIA RTX 3060, 12 GB"). Is there more than one GPU? | Decides model size: about 2B for CPU or ≤ 6 GB, about 4B for 8 GB, about 8B for ≥ 12 GB. Also decides CPU or GPU PaddlePaddle. |
| 2 | **Installed RAM** (GB). | The model plus PaddleOCR needs about 5 GB resident on CPU (measured on the box, see EVALUATION.md). |
| 3 | **CPU model and core count.** | Sets CPU-only timing when there is no usable GPU. |
| 4 | **Free disk space** on the drive for `%LOCALAPPDATA%` (or the chosen install drive). | The venv and Paddle weights take about 3 GB, and each vision model 2-6 GB. |
| 5 | **Windows edition, version and build** (for example "Windows 11 Pro 24H2 build 26100"). | Python/Paddle wheel support and the scheduled-task setup. |
| 6 | **Is Ollama already installed?** If so, which version, which models (`ollama list`), and is `OLLAMA_HOST` set? | The script never installs Ollama. It must listen on 127.0.0.1 only. |
| 7 | **Is Python 3.12 installed** (`py -3.12 --version`)? Is another Python required for other tools? | The worker uses its own venv and does not touch other Python installs. |
| 8 | **Does the desktop sleep or shut down on a schedule?** Typical hours it is on? | Lease length, retry expectations and whether to run as a scheduled task. |
| 9 | **Is it OK to download ~2 GB (qwen3-vl:2b-instruct)** now, and up to ~6 GB later for a larger model if the GPU allows? | `-PullModel` only runs with owner approval. |
| 10 | **Will the desktop reach the staged family service** over the private network #20 sets up (outbound HTTPS only, no inbound port)? | Casey (#20) / Codex (#21) confirm the URL privately, never in GitHub. |

## Measurements to fill in after the owner runs setup (`-Benchmark`)

Mark each item **unmeasured** until a real run supplies it. Do not copy box numbers here.

| Item | Target desktop value |
|---|---|
| Ollama version | _unmeasured_ |
| Vision model and digest (`ollama show`) | _unmeasured_ |
| PaddleOCR / PaddlePaddle versions | _unmeasured_ |
| PaddleOCR time per fixture page (mean / max) | _unmeasured_ |
| Vision model time per line region (mean / max), CPU or GPU | _unmeasured_ |
| Worker peak memory | _unmeasured_ |
| Ollama peak memory / VRAM (`ollama ps`) | _unmeasured_ |
| Fixture scores (exact lines, quantities, abstentions) | _unmeasured_ |
| Desktop shut down mid-job → recovered without a duplicate | _unmeasured (passes against the mock only)_ |
| No external transfer (firewall log or `Get-NetTCPConnection` during a run) | _unmeasured_ |
