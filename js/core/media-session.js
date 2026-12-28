(() => {
	const core = (globalThis.appYaCore = globalThis.appYaCore || {});

	class MediaSession {
		constructor(options = {}) {
			this.source = options.source || null;
			this.transport = options.transport || core.mediaTransport;
			this.observe = options.observe !== false;
			this.adapter = options.adapter || null;
			this.isCurrentEntity = options.isCurrentEntity || null;
			this.onUpdate =
				typeof options.onUpdate === "function"
					? options.onUpdate
					: null;
			this.currentJob = null;
			this._pollTimer = null;
			this._pollVersion = 0;
			this._scope = 0;
			this._lookup = null;
		}

		publish(job) {
			if (job === this.currentJob) return job;
			this.currentJob = job;
			if (this.adapter) this.adapter.currentJob = this.currentJob;
			this.notify();
			return this.currentJob;
		}

		setJob(job) {
			if (job?.entityId && this.isCurrentEntity && !this.isCurrentEntity(job.entityId))
				return this.currentJob;
			return this.publish(this.mergeJob(job));
		}

		reset() {
			this._scope++;
			this._lookup = null;
			this.stopPolling();
			this.publish(null);
		}

		getJob() {
			return this.currentJob;
		}

		mergeJob(incoming) {
			const previous = this.currentJob;
			return core.jobState.merge(previous, incoming);
		}

		updateProgress(update = {}) {
			const job = this.currentJob;
			if (update.entityId && this.isCurrentEntity && !this.isCurrentEntity(update.entityId)) return job;
			// Once the worker identifies a run, unversioned tab progress cannot override it.
			if (Number.isSafeInteger(job?.generation) || (job?.taskId && update.taskId && job.taskId !== update.taskId)) return job;
			if (!job) return this.publish({ state: "downloading", phase: "downloading", ...update });
			const advanced = core.jobState.advance(job, update.state || job.state);
			if (!advanced) return job;
			return this.setJob(core.jobState.isTerminal(advanced)
				? { ...advanced, ...update, state: advanced.state }
				: core.jobState.applyProgress(advanced, update));
		}

		isActive() {
			return core.jobState.isActive(this.currentJob);
		}

		async request(action, data) {
			if (!this.transport) throw new Error("Связь с загрузчиком недоступна");
			return this.transport(action, data);
		}

		async cancel(taskId = this.currentJob?.taskId) {
			if (!taskId) return false;
			const scope = this._scope;
			const generation = this.currentJob?.taskId === taskId ? this.currentJob.generation : undefined;
			const result = await this.request("appya.media.cancel", {
				taskId, ...(generation == null ? {} : { generation }),
			});
			if (result?.success && scope === this._scope && generation == null &&
				this.currentJob?.generation == null && this.currentJob?.taskId === taskId)
				this.setJob({
					...this.currentJob,
					state: "cancelled",
					phase: "cancelled",
				});
			return Boolean(result?.success);
		}

		async retry(entity, item, selection = {}) {
			return this.download(entity, item, selection);
		}

		async cancelBatch(batchId) {
			return this.request("appya.media.batch.cancel", { batchId });
		}

		async download(entity, item, selection = {}) {
			const task = core.downloadPlanner?.plan({
				entity,
				item,
				selection,
			});
			if (!task)
				throw new Error("Для этого элемента не найден доступный файл");
			return this.enqueuePlan(task);
		}

		async enqueuePlan(task) {
			const scope = this._scope;
			const response = await this.request("appya.media.download", task);
			if (!response?.success)
				throw new Error(
					response?.error || "Не удалось начать загрузку",
				);
			if (!this.observe || scope !== this._scope || (this.isCurrentEntity && !this.isCurrentEntity(task.entityId))) return response;
			this.setJob({
				taskId: response.taskId,
				...(Number.isSafeInteger(response.generation) ? { generation: response.generation, revision: 0 } : {}),
				source: task.source,
				entityId: task.entityId,
				itemId: task.itemId,
				kind: task.kind,
				formatId: task.formatId,
				state: "queued",
				phase: "queued",
				percent: null,
			});
			this.startPolling(() => task.entityId);
			return response;
		}

		async downloadMany(
			entity,
			items = entity?.items || [],
			selection = {},
		) {
			const plans = [];
			const errors = [];
			for (const item of items) {
				const plan = core.downloadPlanner?.plan({
					entity,
					item,
					selection,
				});
				if (plan) plans.push(plan);
				else
					errors.push({
						itemId: item?.id,
						error: "Для этого элемента не найден доступный файл",
					});
			}
			return this.enqueuePlans(plans, { entityId: entity.id, errors });
		}

		async enqueuePlans(plans, { entityId, errors = [] } = {}) {
			if (!plans.length)
				throw new Error(errors[0]?.error || "Не удалось сформировать список загрузок");
			const scope = this._scope;
			const response = await this.request("appya.media.download-many", { plans });
			if (!response?.success || !Number.isSafeInteger(response.accepted) ||
				response.accepted < 1 || response.accepted > plans.length) {
				throw new Error(response?.error || response?.errors?.[0]?.error ||
					"Не удалось добавить медиа в загрузки");
			}
			if (this.observe && entityId && scope === this._scope &&
				(!this.isCurrentEntity || this.isCurrentEntity(entityId))) {
				this.startPolling(() => entityId);
			}
			return {
				success: true,
				batchId: response.batchId,
				accepted: response.accepted,
				failed: errors.length + plans.length - response.accepted,
				...(response.duplicates && { duplicates: response.duplicates }),
				errors: [...errors, ...(response.errors || [])],
			};
		}

		notify() {
			try {
				if (this.onUpdate) this.onUpdate(this);
				if (
					this.adapter?.updateButtons &&
					typeof this.adapter.updateButtons === "function"
				) {
					this.adapter.updateButtons();
				}
			} catch (_) {}
		}

		async loadJob(entityId, itemId = null) {
			const source = this.source || this.adapter?.source;
			if (!source || !entityId || !this.transport) return null;
			const scope = this._scope;
			const selected = String(this.currentJob?.entityId) === String(entityId) ? this.currentJob : null;
			const key = JSON.stringify([source, entityId, itemId, selected?.taskId, selected?.kind, selected?.generation]);
			if (this._lookup?.key === key) return this._lookup.promise;
			const lookup = { key };
			this._lookup = lookup;
			lookup.promise = (async () => {
				try {
					const response = await this.request("appya.media.job.get", {
						source, entityId, itemId,
						...(selected ? { taskId: selected.taskId, kind: selected.kind } : {}),
					});
					if (scope !== this._scope || this._lookup !== lookup || (this.isCurrentEntity && !this.isCurrentEntity(entityId)))
						return null;
					const received = response?.job;
					const otherTerminal = received && this.isActive() && received.taskId !== this.currentJob?.taskId &&
						core.jobState.isTerminal(received);
					if (response?.success && received && !otherTerminal && String(received.entityId || entityId) === String(entityId))
						this.setJob(received);
				} catch (_) {} finally {
					if (this._lookup === lookup) this._lookup = null;
				}
				const current = this.currentJob;
				return String(current?.entityId) === String(entityId) ? current : null;
			})();
			return lookup.promise;
		}

		startPolling(getEntityId, intervalMs = 600) {
			if (typeof setTimeout !== "function") return;
			this.stopPolling();
			const version = this._pollVersion;
			const poll = async () => {
				if (version !== this._pollVersion) return;
				this._pollTimer = null;
				const entityId =
					typeof getEntityId === "function"
						? getEntityId()
						: getEntityId;
				if (!entityId) return;
				const job = await this.loadJob(entityId).catch(() => null);
				if (version !== this._pollVersion) return;
				if (core.jobState.isActive(job)) {
					this._pollTimer = setTimeout(poll, intervalMs);
					this._pollTimer?.unref?.();
				} else {
					this._pollTimer = null;
				}
			};
			this._pollTimer = setTimeout(poll, intervalMs);
			this._pollTimer?.unref?.();
		}

		stopPolling() {
			this._pollVersion++;
			if (this._pollTimer && typeof clearTimeout === "function") {
				clearTimeout(this._pollTimer);
				this._pollTimer = null;
			}
		}
	}

	core.MediaSession = MediaSession;
	core.createMediaSession = (options) => new MediaSession(options);
})();
