(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const MAX_PROCESSED_BYTES = 256 * 1024 * 1024;
	const sizeLimit = () =>
		Object.assign(
			new Error(
				"Файл превышает безопасный лимит обработки 256 МБ. Выберите прямой формат меньшего размера.",
			),
			{ code: "PROCESSING_SIZE_LIMIT" },
		);

	function getResponseByteLength(response, fallback = 0) {
		const lengthHeader = response.headers?.get?.("content-length");
		const parsed = Number(lengthHeader);
		if (Number.isFinite(parsed) && parsed > 0) return parsed;
		const contentRange = String(
			response.headers?.get?.("content-range") || "",
		);
		const rangeTotal = Number(contentRange.match(/\/(\d+)$/)?.[1]) || 0;
		if (rangeTotal > 0) return rangeTotal;
		return Math.max(0, Number(fallback) || 0);
	}

	function getContentRange(response) {
		const match = String(
			response.headers?.get?.("content-range") || "",
		).match(/^bytes (\d+)-(\d+)\/(\d+)$/i);
		if (!match) return null;
		const start = Number(match[1]);
		const end = Number(match[2]);
		const total = Number(match[3]);
		return Number.isSafeInteger(start) &&
			Number.isSafeInteger(end) &&
			Number.isSafeInteger(total) &&
			start <= end &&
			end < total
			? { start, end, total }
			: null;
	}

	const cancelled = () =>
		Object.assign(new Error("Download cancelled"), { name: "AbortError" });
	function detectAudioContainer(buffer) {
		const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4));
		if (bytes.length >= 4 && bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43)
			return "flac";
		if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33)
			return "mp3";
		if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && (bytes[1] & 0x06) === 0x02)
			return "mp3";
		return null;
	}
	async function waitForConnection(onStatus, signal, trustOfflineStatus = true) {
		if (signal?.aborted) throw cancelled();
		if (!trustOfflineStatus) return false;
		if (globalThis.navigator?.onLine !== false) return false;
		onStatus?.("waiting_network");
		await new Promise((resolve, reject) => {
			if (typeof globalThis.addEventListener !== "function") {
				resolve();
				return;
			}
			const abort = () => {
				globalThis.removeEventListener?.("online", online);
				reject(cancelled());
			};
			const online = () => {
				globalThis.removeEventListener?.("online", online);
				signal?.removeEventListener?.("abort", abort);
				resolve();
			};
			globalThis.addEventListener("online", online);
			signal?.addEventListener?.("abort", abort, { once: true });
			if (globalThis.navigator?.onLine !== false) online();
			else if (signal?.aborted) abort();
		});
		onStatus?.("downloading");
		return true;
	}

	function delay(ms, signal) {
		if (signal?.aborted) return Promise.reject(cancelled());
		return new Promise((resolve, reject) => {
			const abort = () => {
				clearTimeout(timer);
				reject(cancelled());
			};
			const timer = setTimeout(() => {
				signal?.removeEventListener?.("abort", abort);
				resolve();
			}, ms);
			signal?.addEventListener?.("abort", abort, { once: true });
		});
	}

	function withIdleTimeout(operation, controller, timeoutMs) {
		let timer;
		return Promise.race([
			Promise.resolve().then(operation),
			new Promise((_, reject) => {
				timer = setTimeout(() => {
					reject(new TypeError("Network stalled"));
					controller?.abort();
				}, timeoutMs);
			}),
		]).finally(() => {
			if (typeof clearTimeout === "function") clearTimeout(timer);
		});
	}

	async function fetchBinaryWithProgress(
		targetUrl,
		{
			expectedLength = 0,
			onProgress,
			onStatus,
			idleTimeoutMs = 35000,
			maxRetries = 8,
			ignoreOfflineStatus = false,
			credentials = "omit",
			referrer = null,
			cache = "no-store",
			signal = null,
			rangeConcurrency = 2,
			rangeChunkBytes = null,
			onDiagnostic = null,
			requireContentRange = false,
		} = {},
	) {
		if (signal?.aborted)
			throw Object.assign(new Error("Download cancelled"), {
				name: "AbortError",
			});
		const fetchOptions = {
			cache,
			...(credentials ? { credentials } : {}),
			...(referrer ? { referrer } : {}),
		};
		let lastProgressAt = 0;
		let hadBytes = false;
		let progressAttempt = 0;
		const progress = (loaded, total, complete = false) => {
			const now = Date.now();
			if (!complete && hadBytes && loaded > 0 && now - lastProgressAt < 250) return;
			hadBytes = loaded > 0;
			lastProgressAt = now;
			if (progressAttempt)
				onProgress?.(loaded, total, complete, progressAttempt);
			else onProgress?.(loaded, total, complete);
		};
		const knownLength = Number(expectedLength) || 0;
		const diagnostic = (event, details = {}) => onDiagnostic?.({
			event, ...details, at: Date.now(),
		});
		if (knownLength > MAX_PROCESSED_BYTES) throw sizeLimit();
		const boundedRangeSize = Number.isSafeInteger(rangeChunkBytes) && rangeChunkBytes > 0;
		const rangeLength = boundedRangeSize ? Math.min(rangeChunkBytes, 8 * 1024 * 1024) : 8 * 1024 * 1024;
		const initialRangeEnd = Math.min(rangeLength, knownLength || rangeLength) - 1;
		const timeoutMs = Math.max(100, Number(idleTimeoutMs) || 35000);
		const fetchResponse = async (options) => {
			if (signal?.aborted)
				throw Object.assign(new Error("Download cancelled"), {
					name: "AbortError",
				});
			const controller =
				typeof AbortController === "function"
					? new AbortController()
					: null;
			if (controller && signal) {
				const onParentAbort = () => controller.abort();
				signal.addEventListener("abort", onParentAbort, { once: true });
				// Auto-remove when inner controller resolves so we never accumulate
				// stale listeners on the parent signal across retries.
				controller.signal.addEventListener("abort", () =>
					signal.removeEventListener("abort", onParentAbort), { once: true });
			}
			const reply = await withIdleTimeout(
				() =>
					fetch(targetUrl, {
						...options,
						...(controller ? { signal: controller.signal } : {}),
					}),
				controller,
				timeoutMs,
			);
			return { reply, controller };
		};
		let useRange = boundedRangeSize || knownLength >= rangeLength;
		let response;
		let initialController;
		let failures = 0;
		while (true) {
			await waitForConnection(onStatus, signal, !ignoreOfflineStatus);
			try {
				const fetched = await fetchResponse({
					...fetchOptions,
					...(useRange
						? { headers: { Range: `bytes=0-${initialRangeEnd}` } }
						: {}),
				});
				response = fetched.reply;
				initialController = fetched.controller;
				diagnostic("response", { rangeStart: useRange ? 0 : null,
					rangeEnd: useRange ? initialRangeEnd : null,
					status: response.status,
					contentLength: response.headers?.get?.("content-length") || null,
					contentRange: response.headers?.get?.("content-range") || null });
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				if (
					getResponseByteLength(response, knownLength) >
					MAX_PROCESSED_BYTES
				)
					throw sizeLimit();
				break;
			} catch (error) {
				if (signal?.aborted || error?.name === "AbortError")
					throw error;
				if (error?.code === "PROCESSING_SIZE_LIMIT") throw error;
				if (useRange && globalThis.navigator?.onLine !== false) {
					if (/^HTTP 403$/.test(error.message)) throw error;
					if (!/^HTTP 429$/.test(error.message)) {
						diagnostic("fallback", { reason: "initial_range_unavailable" });
						useRange = false;
						continue;
					}
				}
				if (
					/^HTTP 4\d\d$/.test(error.message) &&
					!/^HTTP (408|429)$/.test(error.message)
				)
					throw error;
				if (++failures > maxRetries) throw error;
				const waited = await waitForConnection(onStatus, signal, !ignoreOfflineStatus);
				if (!waited) {
					onStatus?.("waiting_network");
					await delay(
						Math.min(1000 * 2 ** (failures - 1), 15000),
						signal,
					);
					onStatus?.("downloading");
				}
			}
		}

		const headerRange =
			response.status === 206 ? getContentRange(response) : null;
		const firstRange =
			headerRange ||
			(!requireContentRange && knownLength >= rangeLength && response.status === 206 &&
			Number(response.headers?.get?.("content-length")) === rangeLength
				? { start: 0, end: rangeLength - 1, total: knownLength }
				: null);
		const invalidInitialRange =
			headerRange &&
			(headerRange.start !== 0 ||
				headerRange.end !==
					Math.min(initialRangeEnd, headerRange.total - 1));
		if (response.status === 206 && (!firstRange || invalidInitialRange)) {
			initialController?.abort();
			const fetched = await fetchResponse(fetchOptions);
			response = fetched.reply;
			initialController = fetched.controller;
			if (!response.ok || response.status === 206)
				throw new Error("Invalid media byte range");
		}
		if (
			useRange &&
			firstRange &&
			!invalidInitialRange &&
			response.status === 206
		) {
			try {
				const total = firstRange.total;
				const initialVersion = response.headers?.get?.("etag") ||
					response.headers?.get?.("last-modified") || null;
				if (total > MAX_PROCESSED_BYTES) throw sizeLimit();
				const out = new Uint8Array(total);
				let loaded = 0;
				let lastByteAt = Date.now();
				const parts = [];
				for (let start = 0; start < total; start += rangeLength)
					parts.push({
						start,
						end: Math.min(total - 1, start + rangeLength - 1),
					});
				progress(0, total, false);
				const readPart = async (
					part,
					initialResponse = null,
					firstController = null,
				) => {
					let offset = part.start;
					let pending = initialResponse;
					let controller = firstController;
					let attempts = 0;
					let requestChunkLength = rangeLength;
					while (offset <= part.end) {
						await waitForConnection(onStatus, signal, !ignoreOfflineStatus);
						try {
							let reply = pending;
							const requestEnd = pending
								? part.end
								: Math.min(part.end, offset + requestChunkLength - 1);
							if (!reply) {
								const fetched = await fetchResponse({
									...fetchOptions,
									headers: {
										Range: `bytes=${offset}-${requestEnd}`,
									},
								});
								reply = fetched.reply;
								controller = fetched.controller;
							}
							pending = null;
							if (reply.status !== 206)
								throw new Error(`HTTP ${reply.status}`);
							diagnostic("range_response", { rangeStart: offset,
								rangeEnd: requestEnd, status: reply.status,
								contentLength: reply.headers?.get?.("content-length") || null,
								contentRange: reply.headers?.get?.("content-range") || null,
								retry: attempts, received: loaded, expected: total,
								lastByteAt });
							const range =
								getContentRange(reply) ||
								(!requireContentRange && Number(
									reply.headers?.get?.("content-length"),
								) ===
									requestEnd - offset + 1
									? { start: offset, end: requestEnd, total }
									: null);
							if (
								!range ||
								range.start !== offset ||
								range.end > requestEnd ||
								range.total !== total ||
								(Number(reply.headers?.get?.("content-length")) > 0 &&
									Number(reply.headers.get("content-length")) !== range.end - range.start + 1) ||
								(initialVersion && (reply.headers?.get?.("etag") ||
									reply.headers?.get?.("last-modified")) &&
									initialVersion !== (reply.headers?.get?.("etag") ||
										reply.headers?.get?.("last-modified")))
							)
								throw new Error("Invalid media byte range");
							const responseEnd = range.end;
							const reader = reply.body?.getReader?.();
							if (!reader) {
								const bytes = new Uint8Array(
									await withIdleTimeout(
										() => reply.arrayBuffer(),
										controller,
										timeoutMs,
									),
								);
								if (
									bytes.length !==
									range.end - range.start + 1
								)
									throw new Error(
										"Incomplete media byte range",
									);
								out.set(bytes, offset);
								offset += bytes.length;
								loaded += bytes.length;
								lastByteAt = Date.now();
								progress(loaded, total, false);
							} else {
								while (true) {
									const { done, value } =
										await withIdleTimeout(
											() => reader.read(),
											controller,
											timeoutMs,
										);
									if (done) break;
									if (!value?.byteLength) continue;
									if (
										offset + value.byteLength >
										responseEnd + 1
									)
										throw new Error(
											"Invalid media byte range",
										);
									out.set(value, offset);
									offset += value.byteLength;
									loaded += value.byteLength;
									lastByteAt = Date.now();
									progress(loaded, total, false);
								}
							}
							if (offset <= responseEnd)
								throw new Error("Incomplete media byte range");
							attempts = 0;
						} catch (error) {
							if (signal?.aborted || error?.name === "AbortError")
								throw error;
							controller?.abort();
							diagnostic("range_retry", { rangeStart: offset,
								rangeEnd: part.end, retry: attempts + 1,
								received: loaded, expected: total, lastByteAt,
								reason: /^HTTP \d{3}$/.test(error?.message || "")
									? error.message : error?.name || "network_error" });
							if (
								error.message === "Invalid media byte range" ||
								(/^HTTP 4\d\d$/.test(error.message) &&
									!/^HTTP (408|429)$/.test(error.message))
							)
								throw error;
							if (++attempts > maxRetries) throw error;
							requestChunkLength = Math.min(requestChunkLength, 1024 * 1024,
								Math.max(64 * 1024, Math.floor(requestChunkLength / 2)));
							const waited = await waitForConnection(
								onStatus,
								signal,
								!ignoreOfflineStatus,
							);
							if (!waited) {
								onStatus?.("waiting_network");
								await delay(
									Math.min(
										1000 * 2 ** Math.min(attempts - 1, 4),
										15000,
									),
									signal,
								);
								onStatus?.("downloading");
							}
						}
					}
				};
			if (rangeConcurrency <= 1) {
				await readPart(parts[0], response, initialController);
				for (let index = 1; index < parts.length; index++)
					await readPart(parts[index]);
			} else {
				let next = 1;
				const worker = async () => {
					while (next < parts.length) {
						const part = parts[next++];
						await readPart(part);
					}
				};
				await Promise.all([
					readPart(parts[0], response, initialController),
					...Array.from(
						{ length: Math.min(1, parts.length - 1) },
						() => worker(),
					),
				]);
			}
				progress(total, total, true);
				return out.buffer;
			} catch (rangeErr) {
				if (signal?.aborted || rangeErr?.name === "AbortError")
					throw rangeErr;
				if (rangeErr?.code === "PROCESSING_SIZE_LIMIT") throw rangeErr;
				// A late retry exhaustion must not silently restart a nearly complete file.
				if (rangeErr?.message !== "Invalid media byte range" &&
					!/^HTTP 200$/.test(rangeErr?.message || "")) throw rangeErr;
				diagnostic("fallback", { reason: rangeErr?.message || "invalid_range" });
				initialController?.abort();
				progressAttempt++;
				progress(0, 0, false);
				const fetched = await fetchResponse(fetchOptions);
				response = fetched.reply;
				initialController = fetched.controller;
				if (!response.ok) throw rangeErr;
			}
		}

		// When a server ignores Range, read its full response safely.
		let total = getResponseByteLength(response, expectedLength);
		if (total > MAX_PROCESSED_BYTES) throw sizeLimit();
		let attempts = 0;
		while (true) {
			const chunks = [];
			let received = 0;
			try {
				const reader = response.body?.getReader?.();
				if (!reader) {
					if (total <= 0)
						throw Object.assign(
							new Error(
								"Нельзя безопасно обработать файл без потока и известного размера.",
							),
							{ code: "PROCESSING_SIZE_UNKNOWN" },
						);
					const buffer = await withIdleTimeout(
						() => response.arrayBuffer(),
						initialController,
						timeoutMs,
					);
					progress(
						buffer.byteLength,
						total || buffer.byteLength,
						true,
					);
					if (buffer.byteLength > MAX_PROCESSED_BYTES)
						throw sizeLimit();
					return buffer;
				}
				progress(0, total, false);
				while (true) {
					const { done, value } = await withIdleTimeout(
						() => reader.read(),
						initialController,
						timeoutMs,
					);
					if (done) break;
					if (!value?.byteLength) continue;
					chunks.push(value);
					received += value.byteLength;
					if (received > MAX_PROCESSED_BYTES) throw sizeLimit();
					progress(received, total, false);
				}
				if (total > 0 && received !== total)
					throw new Error("Incomplete media response");
				const out = new Uint8Array(received);
				let offset = 0;
				for (const chunk of chunks) {
					out.set(chunk, offset);
					offset += chunk.byteLength;
				}
				progress(received, total || received, true);
				return out.buffer;
			} catch (error) {
				if (signal?.aborted || error?.name === "AbortError")
					throw error;
				if (
					[
						"PROCESSING_SIZE_LIMIT",
						"PROCESSING_SIZE_UNKNOWN",
					].includes(error?.code)
				)
					throw error;
				initialController?.abort();
				progressAttempt++;
				if (++attempts > maxRetries) throw error;
				const waited = await waitForConnection(onStatus, signal, !ignoreOfflineStatus);
				if (!waited) {
					onStatus?.("waiting_network");
					await delay(
						Math.min(1000 * 2 ** (attempts - 1), 15000),
						signal,
					);
					onStatus?.("downloading");
				}
				try {
					const fetched = await fetchResponse(fetchOptions);
					response = fetched.reply;
					initialController = fetched.controller;
					if (!response.ok)
						throw new Error(`HTTP ${response.status}`);
					total = getResponseByteLength(response, expectedLength);
				} catch (retryError) {
					if (
						/^HTTP 4\d\d$/.test(retryError.message) &&
						!/^HTTP (408|429)$/.test(retryError.message)
					)
						throw retryError;
					if (attempts >= maxRetries) throw retryError;
					continue;
				}
			}
		}
	}

	const activeBlobUrls = new Map();
	globalThis.chrome?.runtime?.onMessage?.addListener?.((message) => {
		if (message?.action !== "appya.media-job-update") return false;
		const job = message.job;
		if (!core.jobState.isTerminal(job)) return false;
		const output = activeBlobUrls.get(job.taskId);
		if (output && output.runId === job.processingRunId) {
			URL.revokeObjectURL(output.url);
			activeBlobUrls.delete(job.taskId);
		}
		return false;
	});

	async function saveBlob(
		bytesOrBlob,
		{
			filename = "media.bin",
			mimeType = "application/octet-stream",
			task = null,
			signal = null,
			runId,
		} = {},
	) {
		if (signal?.aborted) throw cancelled();
		if (typeof document === "undefined" || !document.body || !bytesOrBlob)
			throw new Error("Document is unavailable for saving");
		const blob =
			bytesOrBlob instanceof Blob
				? bytesOrBlob
				: new Blob([bytesOrBlob], { type: mimeType });
		const blobUrl = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		const taskId = task ? core.createMediaTaskId(task) : null;
		try {
			if (task) {
				const reserved = await chrome.runtime.sendMessage({
					action: "appya.media.blob.reserve",
					data: { task, blobUrl, runId },
				});
				if (!reserved?.success)
					throw Object.assign(
						new Error("Browser download tracking is unavailable"),
						{ code: "BROWSER_TRACKING_UNAVAILABLE" },
					);
			}
			if (signal?.aborted) throw cancelled();
			if (taskId) activeBlobUrls.set(taskId, { url: blobUrl, runId });
			anchor.href = blobUrl;
			anchor.download = filename;
			document.body.appendChild(anchor);
			anchor.click();
			if (!taskId) setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
			return { success: true, pending: true, tracked: Boolean(taskId) };
		} catch (error) {
			URL.revokeObjectURL(blobUrl);
			if (taskId && activeBlobUrls.get(taskId)?.url === blobUrl) activeBlobUrls.delete(taskId);
			throw error;
		} finally {
			anchor.remove();
		}
	}

	async function yieldToUi() {
		return new Promise((resolve) => {
			if (typeof requestAnimationFrame !== "function") {
				setTimeout(resolve, 0);
				return;
			}
			let settled = false;
			let frame = null;
			const done = () => {
				if (settled) return;
				settled = true;
				if (frame !== null && typeof cancelAnimationFrame === "function")
					cancelAnimationFrame(frame);
				resolve();
			};
			// Background tabs may suspend animation frames indefinitely.
			const fallback = setTimeout(done, 100);
			frame = requestAnimationFrame(() => {
				clearTimeout(fallback);
				done();
			});
		});
	}

	async function executeTabDownload(
		job,
		{
			fetchCredentials = "omit",
			fetchReferrer = null,
			postprocessMux = null,
			saveOutput = saveBlob,
			onJobUpdate = null,
			showToast = null,
			signal = null,
			diagnostics = false,
			runId,
		} = {},
	) {
		if (!job || !job.url) throw new Error("Некорректная задача скачивания");
		if (
			(Number(job.contentLength) || 0) +
				(Number(job.audioContentLength) || 0) >
			MAX_PROCESSED_BYTES
		)
			throw sizeLimit();

		const taskId = job.taskId || core.createMediaTaskId(job);
		const diagnostic = (event, details = {}) => {
			if (!diagnostics) return;
			console.info("[appYa/download-diagnostic]", {
				taskId, formatId: job.formatId || null,
				videoId: job.entityId || null, phase: currentJob.phase,
				event, ...details,
			});
		};
		let currentJob = {
			taskId,
			source: job.source,
			entityId: job.entityId,
			itemId: job.itemId,
			kind: job.kind,
			formatId: job.formatId,
			state: "downloading",
			phase: "downloading",
			percent: null,
		};
		onJobUpdate?.(currentJob);

		const sendProgress = (data) => {
			if (signal?.aborted) return;
			globalThis.chrome?.runtime?.sendMessage?.(
				{ action: "appya.media.progress", data: { ...data, runId } },
				() => void globalThis.chrome?.runtime?.lastError,
			);
		};
		const updateNetworkPhase = (phase) => {
			if (currentJob.phase === phase) return;
			currentJob.phase = phase;
			onJobUpdate?.(currentJob);
			sendProgress({
				task: job,
				state: "downloading",
				phase,
				bytesReceived: currentJob.bytesReceived || 0,
				totalBytes: currentJob.totalBytes || -1,
				percent: currentJob.percent,
			});
		};

		sendProgress({
			task: job,
			state: "downloading",
			phase: "downloading",
			percent: null,
		});

		let activeMediaFormat = job.formatId || "unknown";
		let activeMediaStream = job.kind === "audio" ? "audio" : "video";
		try {
			let videoBytes;
			let audioBytes;

			if (job.requiresMerge && job.audioUrl) {
				let videoLoaded = 0;
				let videoTotal = Number(job.contentLength) || 0;
				let audioLoaded = 0;
				let audioTotal = Number(job.audioContentLength) || 0;
				let progressAttempt = 0;
				const reportCombinedProgress = (phase) => {
					const loaded = videoLoaded + audioLoaded;
					const total = videoTotal > 0 && audioTotal > 0
						? videoTotal + audioTotal : -1;
					const percent = total > 0
						? Math.min(98, Math.floor((loaded / total) * 98)) : null;
					if (currentJob) {
						currentJob.phase = phase;
						currentJob.bytesReceived = loaded;
						currentJob.totalBytes = total;
						currentJob.percent = percent;
						currentJob.lastProgressAt = Date.now();
						currentJob.progressAttempt = progressAttempt;
						onJobUpdate?.(currentJob);
					}
					const data = {
						task: job,
						state: "downloading",
						phase,
						bytesReceived: loaded,
						totalBytes: total,
						lastProgressAt: currentJob.lastProgressAt,
						progressAttempt,
					};
					data.percent = percent;
					sendProgress(data);
				};

				const fetchVideo = () => fetchBinaryWithProgress(job.url, {
						...(job.fallbackUrl ? { maxRetries: 1, idleTimeoutMs: 15000, ignoreOfflineStatus: true } : {}),
						expectedLength: videoTotal,
						credentials: fetchCredentials,
						referrer: fetchReferrer,
						signal,
						rangeConcurrency: 1,
						requireContentRange: Boolean(job.requiresMerge),
						onDiagnostic: diagnostic,
						onStatus: updateNetworkPhase,
						onProgress: (loaded, total, _complete, attempt) => {
							progressAttempt = Math.max(progressAttempt, attempt || 0);
							videoLoaded = loaded;
							if (total > 0) videoTotal = total;
							reportCombinedProgress("video");
						},
					});
				const fetchAudio = () => fetchBinaryWithProgress(job.audioUrl, {
						rangeChunkBytes: core.sources?.get?.(job.source)?.mergeAudioRangeChunkBytes,
						...(job.fallbackUrl ? { maxRetries: 1, idleTimeoutMs: 15000, ignoreOfflineStatus: true } : {}),
						expectedLength: audioTotal,
						credentials: fetchCredentials,
						referrer: fetchReferrer,
						signal,
						rangeConcurrency: 1,
						requireContentRange: Boolean(job.requiresMerge),
						onDiagnostic: diagnostic,
						onStatus: updateNetworkPhase,
						onProgress: (loaded, total, _complete, attempt) => {
							progressAttempt = Math.max(progressAttempt, attempt || 0);
							audioLoaded = loaded;
							if (total > 0) audioTotal = total;
							reportCombinedProgress("audio");
						},
					});
				// Avoid overlapping requests while resuming two media streams.
				const vBuf = await fetchVideo();
				if (videoTotal > 0 && vBuf.byteLength !== videoTotal)
					throw new Error("Incomplete video track");
				diagnostic("video_complete", { received: vBuf.byteLength, expected: videoTotal });
				reportCombinedProgress("audio");
				activeMediaStream = "audio";
				activeMediaFormat = job.audioFormatId || "unknown";
				const aBuf = await fetchAudio();
				if (audioTotal > 0 && aBuf.byteLength !== audioTotal)
					throw new Error("Incomplete audio track");
				diagnostic("audio_complete", { received: aBuf.byteLength, expected: audioTotal });
				videoBytes = vBuf;
				audioBytes = aBuf;
				if (
					videoBytes.byteLength + audioBytes.byteLength >
					MAX_PROCESSED_BYTES
				)
					throw sizeLimit();
			} else {
				const fetchMedia = core.sources?.get?.(job.source)?.fetchDownloadBytes || fetchBinaryWithProgress;
				videoBytes = await fetchMedia(job.url, {
					expectedLength: Number(job.contentLength) || 0,
					credentials: fetchCredentials,
					referrer: fetchReferrer,
					signal,
					requireContentRange: Boolean(job.requiresMerge),
					onDiagnostic: diagnostic,
					onStatus: updateNetworkPhase,
					onProgress: (loaded, total, _complete, attempt, transfer) => {
						const percent =
							Number.isFinite(transfer?.percent) ? Math.min(98, Math.max(0, transfer.percent)) : total > 0
								? Math.min(
										98,
										Math.floor((loaded / total) * 98),
									)
								: null;
						if (currentJob) {
							currentJob.bytesReceived = loaded;
							currentJob.totalBytes = total || -1;
							currentJob.percent = percent;
							currentJob.lastProgressAt = Date.now();
							currentJob.progressAttempt = attempt;
							onJobUpdate?.(currentJob);
						}
						sendProgress({
							task: job,
							state: "downloading",
							phase: "downloading",
							percent,
							lastProgressAt: currentJob.lastProgressAt,
							progressAttempt: attempt,
							bytesReceived: loaded,
							totalBytes: total || -1,
						});
					},
				});
			}

			// Muxing or metadata tagging phase
			const isMux = Boolean(job.requiresMerge && audioBytes);
			const isAudioTag = job.processors?.some(
				(p) => p.type === "audio-tag",
			);
			const isAudioExtract = job.processors?.some((p) => p.type === "audio-extract");
			const phase = isMux ? "muxing" : isAudioTag ? "tagging" : isAudioExtract ? "processing" : "saving";
			currentJob.state = isMux || isAudioTag || isAudioExtract ? "processing" : "saving";
			currentJob.phase = phase;
			currentJob.percent = null;
			diagnostic("processing_start", { received: videoBytes.byteLength + (audioBytes?.byteLength || 0) });
			onJobUpdate?.(currentJob);

			sendProgress({
				task: job,
				state: currentJob.state,
				phase,
				percent: null,
				bytesReceived:
					videoBytes.byteLength + (audioBytes?.byteLength || 0),
				totalBytes:
					videoBytes.byteLength + (audioBytes?.byteLength || 0),
			});

			if (showToast)
				showToast(
					isMux ? "Склеиваем видео и аудио…" : "Подготовка файла…",
				);
			await yieldToUi();

			const metadata = {
				title: job.title,
				author: job.author,
				publishDate: job.publishDate,
				description: job.description,
			};

			let finalBytes;
			let outputTask = job;
			if (isMux) {
				const videoRep = {
					container: job.container || "mp4",
					mime: job.mime || "video/mp4",
				};
				const audioRep = {
					container: job.audioContainer || "m4a",
					mime: job.audioMime || "audio/mp4",
				};
				const backend = core.muxerRegistry.resolve(videoRep, audioRep);
				if (!backend)
					throw new Error("Совместимый MP4 muxer не загружен");
				finalBytes = await backend.mux({ videoBytes, audioBytes }, metadata);
				if (postprocessMux) finalBytes = await postprocessMux(finalBytes, job);
				if (!finalBytes?.byteLength)
					throw new Error("Muxer returned an empty file");
				diagnostic("mux_complete", { received: finalBytes.byteLength });
			} else if (isAudioExtract) {
				if (!globalThis.appYaMediaProcessing?.extractAudio) throw new Error("Обработчик аудиодорожки не загружен");
				finalBytes = await globalThis.appYaMediaProcessing.extractAudio(videoBytes, { signal, title: job.title, author: job.author });
			} else if (isAudioTag) {
				const prepareAudio = core.sources?.get?.(job.source)?.prepareAudioBytes;
				if (prepareAudio) {
					videoBytes = await prepareAudio(videoBytes, {
						signal,
						onProgress: (value) => {
							currentJob.phase = "processing";
							currentJob.percent = Math.min(99, Math.max(0, Math.floor(value)));
							currentJob.lastProgressAt = Date.now();
							onJobUpdate?.(currentJob);
							sendProgress({ task: job, state: "processing", phase: "processing", percent: currentJob.percent,
								lastProgressAt: currentJob.lastProgressAt });
						},
					});
					currentJob.phase = "tagging";
					currentJob.percent = null;
					onJobUpdate?.(currentJob);
					sendProgress({ task: job, state: "processing", phase: "tagging", percent: null });
				}
				const actualContainer = detectAudioContainer(videoBytes);
				if (!actualContainer) {
					const prefix = new Uint8Array(videoBytes, 0, Math.min(videoBytes.byteLength, 32));
					const first = prefix.find((byte) => byte !== 0x20 && byte !== 0x0a && byte !== 0x0d && byte !== 0x09);
					if (first === 0x3c || first === 0x7b || first === 0x5b)
						throw Object.assign(new Error("Site returned a document instead of audio"), {
							code: "MEDIA_RESPONSE_NOT_AUDIO",
						});
					throw Object.assign(new Error("Audio format is not MP3 or FLAC"), {
						code: "AUDIO_FORMAT_UNSUPPORTED",
					});
				}
				if (actualContainer !== job.container) {
					outputTask = {
						...job,
						container: actualContainer,
						mime: actualContainer === "flac" ? "audio/flac" : "audio/mpeg",
						filename: String(job.filename || "media.bin").replace(/\.(?:mp3|flac)$/i, `.${actualContainer}`),
					};
				}
				let coverData = null;
				if (job.requireCover && !job.coverUrl)
					throw Object.assign(new Error("Track cover is unavailable"), {
						code: "COVER_UNAVAILABLE",
					});
				if (job.coverUrl) {
					const coverController = new AbortController();
					const abortCover = () => coverController.abort();
					signal?.addEventListener?.("abort", abortCover, { once: true });
					if (signal?.aborted) abortCover();
					const coverTimeout = setTimeout(abortCover, 10000);
					try {
						coverData = await fetchBinaryWithProgress(job.coverUrl, {
							// Covers are public assets; credentials make wildcard CORS fail.
							credentials: "omit",
							signal: coverController.signal,
							idleTimeoutMs: 5000,
						});
					} catch (error) {
						if (signal?.aborted) throw error;
						if (job.requireCover)
							throw Object.assign(new Error("Track cover could not be loaded"), {
								code: "COVER_FETCH_FAILED",
							});
					} finally {
						clearTimeout(coverTimeout);
						signal?.removeEventListener?.("abort", abortCover);
					}
				}
				if (job.requireCover && !coverData?.byteLength)
					throw Object.assign(new Error("Track cover is empty"), {
						code: "COVER_FETCH_FAILED",
					});
				try {
					finalBytes = core.tagAudioBuffer(
						videoBytes,
						{
							...job.metadata,
							...(coverData
								? { coverData: new Uint8Array(coverData) }
								: {}),
						},
						actualContainer,
					);
				} catch (error) {
					if (!job.requireCover && coverData && error?.code === "COVER_IMAGE_UNSUPPORTED") {
						finalBytes = core.tagAudioBuffer(videoBytes, job.metadata, actualContainer);
					} else {
						if (!error?.code)
							error.code = actualContainer === "flac" ? "FLAC_TAG_FAILED" : "ID3_TAG_FAILED";
						throw error;
					}
				}
			} else if (
				globalThis.appYaMp4?.injectMetadata &&
				(job.container === "mp4" || !job.container)
			) {
				finalBytes = globalThis.appYaMp4.injectMetadata(
					videoBytes,
					metadata,
				);
			} else {
				finalBytes = videoBytes;
			}

			if (signal?.aborted)
				throw Object.assign(new Error("Download cancelled"), {
					name: "AbortError",
				});
			sendProgress({
				task: job,
				state: "saving",
				phase: "handoff",
				percent: null,
			});
			currentJob.phase = "handoff";
			onJobUpdate?.(currentJob);
			const handoff = await saveOutput(finalBytes, {
				task: outputTask,
				filename: outputTask.filename || "media.bin",
				mimeType: outputTask.mime,
				signal,
				runId,
			});
			videoBytes = null;
			audioBytes = null;
			finalBytes = null;
			currentJob.state = "saving";
			currentJob.phase = "saving";
			currentJob.percent = null;
			sendProgress({ task: job, state: "saving", phase: "saving", percent: null });
			diagnostic("browser_handoff", { received: outputTask?.contentLength || null });
			onJobUpdate?.(currentJob);

			if (showToast)
				showToast(
					"Файл передан браузеру. Ожидаем подтверждения сохранения.",
				);
			return handoff;
		} catch (error) {
			if (/^HTTP 403$/.test(error?.message || ""))
				error.message = `HTTP 403 (${activeMediaStream}, format ${activeMediaFormat})`;
			if (!error?.code && error?.name !== "AbortError") {
				error.code =
					currentJob.phase === "tagging"
						? "AUDIO_TAG_FAILED"
						: currentJob.phase === "saving"
								? "BROWSER_HANDOFF_FAILED"
								: "MEDIA_FETCH_FAILED";
			}
			currentJob.state = signal?.aborted ? "cancelled" : "failed";
			currentJob.phase = currentJob.state;
			currentJob.error = error?.message || "Ошибка скачивания";
			onJobUpdate?.(currentJob);
			if (showToast) showToast(error?.message || "Ошибка скачивания");
			throw error;
		}
	}

	core.fetchBinaryWithProgress = fetchBinaryWithProgress;
	core.saveBlob = saveBlob;
	core.executeTabDownload = executeTabDownload;
})();
