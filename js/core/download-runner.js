(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});
	const MAX_PROCESSED_BYTES = core.formatPlanner?.maxProcessedBytes || 256 * 1024 * 1024;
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
			maxBytes = MAX_PROCESSED_BYTES,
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
		const limit = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? Math.min(MAX_PROCESSED_BYTES, maxBytes) : MAX_PROCESSED_BYTES;
		const knownLength = Number(expectedLength) || 0;
		const diagnostic = (event, details = {}) => onDiagnostic?.({
			event, ...details, at: Date.now(),
		});
		if (knownLength > limit) throw sizeLimit();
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
			let requestSignal = controller?.signal || signal;
			if (controller && signal) {
				if (globalThis.AbortSignal?.any) requestSignal = AbortSignal.any([signal, controller.signal]);
				else {
					const onAbort = () => controller.abort();
					signal.addEventListener("abort", onAbort, { once: true });
					controller.signal.addEventListener("abort", () => signal.removeEventListener("abort", onAbort), { once: true });
				}
			}
			try {
				const reply = await withIdleTimeout(() => fetch(targetUrl, {
					...options, ...(requestSignal ? { signal: requestSignal } : {}),
				}), controller, timeoutMs);
				if (!reply.ok) controller?.abort();
				else if (getResponseByteLength(reply) > limit || getContentRange(reply)?.total > limit) throw sizeLimit();
				return { reply, controller };
			} catch (error) {
				controller?.abort();
				throw error;
			}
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
			if (!response.ok || response.status === 206) {
				initialController?.abort();
				throw new Error("Invalid media byte range");
			}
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
				if (total > limit) throw sizeLimit();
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
							controller?.abort();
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
								error.code === "PROCESSING_SIZE_LIMIT" || error.message === "Invalid media byte range" ||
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
				if (!response.ok || response.status === 206) {
					initialController?.abort();
					throw rangeErr;
				}
			}
		}

		// When a server ignores Range, read its full response safely.
		let attempts = 0;
		while (true) {
			const chunks = [];
			let received = 0;
			try {
				if (!response) {
					const fetched = await fetchResponse(fetchOptions);
					initialController = fetched.controller;
					if (!fetched.reply.ok || fetched.reply.status === 206) throw new Error("HTTP " + fetched.reply.status);
					response = fetched.reply;
				}
				const total = getResponseByteLength(response, expectedLength);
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
					if (buffer.byteLength > limit) throw sizeLimit();
					progress(
						buffer.byteLength,
						total || buffer.byteLength,
						true,
					);
					initialController?.abort();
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
					if (received > limit) throw sizeLimit();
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
				initialController?.abort();
				return out.buffer;
			} catch (error) {
				initialController?.abort();
				response = null;
				if (signal?.aborted || error?.name === "AbortError" ||
					["PROCESSING_SIZE_LIMIT", "PROCESSING_SIZE_UNKNOWN"].includes(error?.code) ||
					(/^HTTP 4\d\d$/.test(error.message) && !/^HTTP (408|429)$/.test(error.message))) throw error;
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
			}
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

	// Pick the first usable image, regardless of the server's Content-Type.
	// MP4 covr supports JPEG/PNG. Convert modern artwork locally when possible.
	async function compatibleCover(bytes, mp4) {
		const mime = core.coverMime?.(bytes);
		if (!mime) return;
		if (mime === "image/jpeg" || mime === "image/png") {
			// A truncated CDN response can still start with a valid signature.
			// Check decodability without re-encoding the original artwork.
			if (globalThis.createImageBitmap) {
				const preview = await createImageBitmap(new Blob([bytes], { type: mime }), { resizeWidth: 1, resizeHeight: 1 });
				preview.close();
			}
			return bytes;
		}
		if (globalThis.createImageBitmap && globalThis.OffscreenCanvas) {
			const image = await createImageBitmap(new Blob([bytes], { type: mime }));
			try {
				const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
				const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)),
					Math.max(1, Math.round(image.height * scale)));
				canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
				const blob = await canvas.convertToBlob({ type: "image/png" });
				if (blob.size <= 8 * 1024 * 1024) return new Uint8Array(await blob.arrayBuffer());
			} finally { image.close(); }
		}
		if (!mp4) return bytes;
	}

	async function fetchCover(job, signal, mp4 = false) {
		if (!job.coverUrl) {
			if (job.requireCover) throw Object.assign(new Error("Track cover is unavailable"), { code: "COVER_UNAVAILABLE" });
			return;
		}
		const controller = new AbortController();
		const abort = () => controller.abort();
		signal?.addEventListener?.("abort", abort, { once: true });
		const timeout = setTimeout(abort, 10000);
		try {
			const urls = [job.coverUrl, ...(job.coverAlternatives || [])];
			for (const url of urls) {
				if (signal?.aborted) throw cancelled();
				if (controller.signal.aborted) break;
				try {
					const bytes = await fetchBinaryWithProgress(url, {
						credentials: "omit", signal: controller.signal, maxRetries: 0,
						idleTimeoutMs: urls.length > 1 ? 3000 : 5000, maxBytes: 8 * 1024 * 1024,
					});
					if (!bytes.byteLength) continue;
					const cover = await compatibleCover(new Uint8Array(bytes), mp4);
					if (cover) return cover;
				} catch {
					if (signal?.aborted) throw cancelled();
				}
			}
			if (job.requireCover) throw Object.assign(new Error("Track cover could not be loaded"), { code: "COVER_FETCH_FAILED" });
		} finally {
			clearTimeout(timeout);
			signal?.removeEventListener?.("abort", abort);
			abort();
		}
	}

	async function executeTabDownload(
		job,
		{
			fetchCredentials = "omit",
			fetchReferrer = null,
			postprocessMux = null,
			saveOutput = core.saveBlob,
			reportProgress = core.reportDownloadProgress,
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
			if (!signal?.aborted) reportProgress?.({ ...data, runId });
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

				const fetchStream = (url, phase, expectedLength, rangeChunkBytes) =>
					fetchBinaryWithProgress(url, {
						...(job.fallbackUrl ? { maxRetries: 1, idleTimeoutMs: 15000, ignoreOfflineStatus: true } : {}),
						expectedLength, rangeChunkBytes, credentials: fetchCredentials,
						referrer: fetchReferrer, signal, rangeConcurrency: 1,
						requireContentRange: Boolean(job.requiresMerge),
						onDiagnostic: diagnostic, onStatus: updateNetworkPhase,
						onProgress: (loaded, total, _complete, attempt) => {
							progressAttempt = Math.max(progressAttempt, attempt || 0);
							if (phase === "video") {
								videoLoaded = loaded;
								if (total > 0) videoTotal = total;
							} else {
								audioLoaded = loaded;
								if (total > 0) audioTotal = total;
							}
							reportCombinedProgress(phase);
						},
					});
				// Avoid overlapping requests while resuming two media streams.
				const vBuf = await fetchStream(job.url, "video", videoTotal);
				if (videoTotal > 0 && vBuf.byteLength !== videoTotal)
					throw new Error("Incomplete video track");
				diagnostic("video_complete", { received: vBuf.byteLength, expected: videoTotal });
				reportCombinedProgress("audio");
				activeMediaStream = "audio";
				activeMediaFormat = job.audioFormatId || "unknown";
				const aBuf = await fetchStream(job.audioUrl, "audio", audioTotal,
					core.sources?.get?.(job.source)?.mergeAudioRangeChunkBytes);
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
			const isMetadata = job.processors?.some((p) => p.type === "metadata");
			const phase = isMux ? "muxing" : isAudioTag || isMetadata ? "tagging" : isAudioExtract ? "processing" : "saving";
			currentJob.state = isMux || isAudioTag || isAudioExtract || isMetadata ? "processing" : "saving";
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
				...job.metadata,
				title: job.metadata?.title || job.title,
				artist: job.metadata?.artist || job.author,
				author: job.author,
				publishDate: job.publishDate,
				description: job.description,
				sourceUrl: core.sources?.get?.(job.source)?.publicMediaUrl?.(job),
			};
			const tagVideo = isMetadata && !isMux && job.container === "mp4";
			if (tagVideo && !globalThis.appYaMp4?.containsVideo?.(videoBytes)) {
				throw Object.assign(new Error("Missing or incomplete MP4 video"), { code: "MEDIA_RESPONSE_NOT_VIDEO" });
			}
			if (isMux || tagVideo) metadata.coverData = await fetchCover(job, signal, true);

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
				// Finalizers may rebuild moov. Write tags exactly once to the last container.
				const inject = postprocessMux && globalThis.appYaMp4?.injectMetadata;
				finalBytes = await backend.mux({ videoBytes, audioBytes }, inject ? {} : metadata);
				if (postprocessMux) finalBytes = await postprocessMux(finalBytes, job);
				if (inject) finalBytes = inject(finalBytes, metadata);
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
						signal, consume: true,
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
				const audio = ArrayBuffer.isView(videoBytes)
					? new Uint8Array(videoBytes.buffer, videoBytes.byteOffset, videoBytes.byteLength)
					: new Uint8Array(videoBytes);
				const { codec: actualContainer, start } = await core.inspectAudio(audio.length,
					(offset, length) => audio.subarray(offset, offset + length));
				// ID3Writer removes only one tag. Keep all FLAC blocks for the Vorbis editor.
				if (actualContainer === "mp3" && start) videoBytes = audio.subarray(start);
				const mime = actualContainer === "flac" ? "audio/flac" : "audio/mpeg";
				if (actualContainer !== job.container || job.mime !== mime) {
					outputTask = {
						...job,
						container: actualContainer,
						mime,
						filename: String(job.filename || "media.bin").replace(/\.(?:mp3|flac)$/i, `.${actualContainer}`),
					};
				}
				const coverData = await fetchCover(job, signal);
				if (coverData) metadata.coverData = coverData;
				try {
					finalBytes = core.tagAudioBuffer(videoBytes, metadata, actualContainer);
				} catch (error) {
					error.code ||= actualContainer === "flac" ? "FLAC_TAG_FAILED" : "ID3_TAG_FAILED";
					throw error;
				}
			} else if (tagVideo) {
				finalBytes = globalThis.appYaMp4.injectMetadata(videoBytes, metadata);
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
				mimeType: isAudioExtract ? "audio/mp4" : isMux || tagVideo ? "video/mp4" : outputTask.mime,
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
	core.executeTabDownload = executeTabDownload;
})();
