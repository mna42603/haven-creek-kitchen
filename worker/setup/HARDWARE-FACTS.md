# Desktop hardware facts (owner questions and answers)

The target is the family Windows desktop. Nothing has been installed or run on it by the worker team. The answers below were collected read-only and are recorded generically. `setup-windows.ps1 -ReportOnly` collects the same facts locally into `hardware-facts.json` without installing anything or using the network.

| # | Question | Why it matters | Answer (read-only, 2026-12-14) |
|---|---|---|---|
| 1 | **GPU model and VRAM.** Is there more than one GPU? | Decides model size and whether PaddlePaddle runs on CPU or GPU. | NVIDIA GeForce RTX 2060, 6 GB VRAM, 1 GPU |
| 2 | **Installed RAM** (GB). | Memory budget for PaddleOCR plus the vision model. | 64 GB |
| 3 | **CPU model and core count.** | Sets CPU timing if part of the model runs on the CPU. | Intel Core i5-9600K, 6 cores / 6 threads |
| 4 | **Free disk space** on the system drive. | The venv and Paddle weights take about 3 GB, and each vision model 2-6 GB. | About 375 GB free |
| 5 | **Windows edition and version.** | Python/Paddle wheel support and the scheduled-task setup. | Windows 11 Home (current build) |
| 6 | **Is Ollama already installed?** Which version, and is a vision model present? | The script never installs Ollama. | Ollama 0.40.22 installed. qwen3-vl not pulled yet. Other general models present. |
| 7 | **Is Python 3.12 installed?** | The worker uses its own venv and does not touch other Python installs. | Python 3.12 installed (per-user) |
| 8 | **Does the desktop sleep or shut down on a schedule?** | Lease length, retry expectations and whether to run as a scheduled task. | Sleep on AC power: never |
| 9 | **Is it OK to download ~2 GB (qwen3-vl:2b-instruct)?** | `-PullModel` only runs with owner approval. | Approved (owner, 2026-12-14): the `qwen3-vl:2b-instruct` download (about 2 GB, via `-PullModel`). A larger model (about 6 GB) is not approved. |
| 10 | **Loopback-only pilot on the desktop** acceptable? | Decides how the worker reaches the job service. Details stay private, never in GitHub. | Decided (owner, 2026-12-14): desktop-only, over loopback on the same computer. |

## What 6 GB of VRAM means

- `qwen3-vl:2b-instruct` (about 1.9 GB on disk, 2.3 GB reported loaded on the box) should fit fully in 6 GB of VRAM.
- A larger vision model (about 4B or more) probably will not fit fully on the GPU. It would run partly on the CPU and be slower, or need more memory. Treat a larger model as a separate decision, after measuring the 2B instruct model on the desktop.
- These are expectations from model sizes, not desktop measurements.

## Ollama binding

- The worker always connects to Ollama at `http://127.0.0.1:<port>`. The port defaults to 11434 and can be changed with `HCK_OLLAMA_PORT` (or a loopback `HCK_OLLAMA_URL`). This works whether Ollama listens on loopback only or on more interfaces, because a listener on all interfaces also accepts loopback connections.
- The worker and `setup-windows.ps1` never read Ollama's bind setting to decide where to connect, and never set, change or unset `OLLAMA_HOST`.
- If `OLLAMA_HOST` is set (process, user or machine environment) and is not loopback-only, the setup script prints a neutral warning and changes nothing. `hardware-facts.json` records only whether it is set, its scope and whether it is loopback-only, not its value.
- The worker's network guard still allows recognition traffic only to loopback addresses. Whether and how Ollama's own bind setting should change is an owner decision outside this script.
- The existing Ollama bind setting is left unchanged for now by owner decision; the worker connects only via loopback.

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
