import { useRef, useState, type ReactNode } from "react";
import {
	FiBookmark,
	FiFolder,
	FiFolderPlus,
	FiMessageSquare,
	FiPlusSquare,
	FiX,
} from "react-icons/fi";
import type { ProjectSummary, SessionSummary } from "../types";
import type { ChatState } from "../use-chat";
import { useT } from "../i18n";

interface LeftPanelProps {
	chat: ChatState;
	send: (
		msg:
			| { type: "new_chat" }
			| { type: "list_sessions" }
			| { type: "list_projects" }
			| { type: "switch_session"; path: string }
			| { type: "switch_conversation"; id: string }
			| { type: "set_cwd"; path: string }
			| { type: "create_workspace"; path: string }
			| { type: "add_project"; path: string }
			| { type: "remove_project"; path: string },
	) => boolean;
}

function formatModified(ts: number): string {
	const d = new Date(ts);
	const now = new Date();
	const sameDay = d.toDateString() === now.toDateString();
	if (sameDay) {
		return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	}
	return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** One workspace row: click to switch; hover reveals a pin/unpin action. */
function ProjectRow({
	p,
	active,
	onOpen,
	onAct,
	actTitle,
	actIcon,
}: {
	p: ProjectSummary;
	active: boolean;
	onOpen: () => void;
	onAct: () => void;
	actTitle: string;
	actIcon: ReactNode;
}) {
	const t = useT();
	const name = p.path.split(/[\\/]/).pop() || p.path;
	return (
		<div className={`project-row ${active ? "active" : ""}`}>
			<button
				type="button"
				className={`project-item ${active ? "active" : ""}`}
				title={p.path}
				onClick={onOpen}
			>
				<FiFolder className="project-icon" />
				<span className="project-info">
					<span className="project-name">{name}</span>
					<span className="project-path">{p.path}</span>
				</span>
				{p.pinned ? (
					<span className="project-pin" title={t("pinnedWorkspace")}>
						<FiBookmark />
					</span>
				) : (
					<span className="project-time">{formatModified(p.lastUsed)}</span>
				)}
			</button>
			<button
				type="button"
				className="project-act"
				title={actTitle}
				aria-label={actTitle}
				onClick={onAct}
			>
				{actIcon}
			</button>
		</div>
	);
}

export function LeftPanel({ chat, send }: LeftPanelProps) {
	const t = useT();
	const currentFile = chat.state?.sessionFile;
	const currentCwd = chat.state?.cwd;
	const sessions = chat.sessions;
	const projects = chat.projects;
	const pinned = projects.filter((p) => p.pinned);
	const recent = projects.filter((p) => !p.pinned);

	const [showCreate, setShowCreate] = useState(false);
	const [showAdd, setShowAdd] = useState(false);
	const [wsPath, setWsPath] = useState("");
	const [addPath, setAddPath] = useState("");
	const createPathRef = useRef<HTMLInputElement>(null);

	const displayName = (s: SessionSummary): string => {
		const title = s.name || s.firstMessage.trim();
		return title.length > 0 ? title : t("emptyChat");
	};

	const closeForms = () => {
		setShowCreate(false);
		setShowAdd(false);
		setWsPath("");
		setAddPath("");
	};

	const toggleCreate = () => {
		setShowAdd(false);
		const next = !showCreate;
		setShowCreate(next);
		if (next) setTimeout(() => createPathRef.current?.focus(), 0);
	};
	const toggleAdd = () => {
		setShowCreate(false);
		setShowAdd(!showAdd);
	};

	return (
		<aside className="panel panel-left">
			<div className="panel-projects">
				<div className="panel-section-head">
					<span className="panel-section-title">{t("workspaces")}</span>
					<span className="panel-section-actions">
						<button
							type="button"
							className="icon-btn"
							title={t("createWorkspace")}
							aria-label={t("createWorkspace")}
							onClick={toggleCreate}
						>
							<FiPlusSquare />
						</button>
						<button
							type="button"
							className="icon-btn"
							title={t("addWorkspace")}
							aria-label={t("addWorkspace")}
							onClick={toggleAdd}
						>
							<FiFolderPlus />
						</button>
					</span>
				</div>

				{showCreate && (
					<form
						className="project-form"
						onSubmit={(e) => {
							e.preventDefault();
							if (!wsPath.trim()) return;
							send({ type: "create_workspace", path: wsPath.trim() });
							closeForms();
						}}
					>
						<label className="project-form-label" htmlFor="ws-create-path">
							{t("workspacePathLabel")}
						</label>
						<input
							id="ws-create-path"
							className="project-form-input mono"
							ref={createPathRef}
							value={wsPath}
							placeholder={t("createWorkspacePlaceholder")}
							onChange={(e) => setWsPath(e.target.value)}
						/>
						<div className="project-form-actions">
							<button type="button" className="btn" onClick={closeForms}>
								{t("cancel")}
							</button>
							<button type="submit" className="btn primary">
								{t("createBtn")}
							</button>
						</div>
					</form>
				)}

				{showAdd && (
					<form
						className="project-form"
						onSubmit={(e) => {
							e.preventDefault();
							if (!addPath.trim()) return;
							send({ type: "add_project", path: addPath.trim() });
							closeForms();
						}}
					>
						<label className="project-form-label" htmlFor="ws-path">
							{t("workspacePathLabel")}
						</label>
						<input
							id="ws-path"
							className="project-form-input mono"
							value={addPath}
							placeholder={t("workspacePathPlaceholder")}
							onChange={(e) => setAddPath(e.target.value)}
						/>
						<div className="project-form-actions">
							<button type="button" className="btn" onClick={closeForms}>
								{t("cancel")}
							</button>
							<button type="submit" className="btn primary">
								{t("addBtn")}
							</button>
						</div>
					</form>
				)}

				<div className="projects-scroll">
					{pinned.map((p) => (
						<ProjectRow
							key={p.path}
							p={p}
							active={currentCwd === p.path}
							onOpen={() => {
								if (currentCwd !== p.path) send({ type: "set_cwd", path: p.path });
							}}
							actTitle={t("unpinWorkspace")}
							actIcon={<FiX />}
							onAct={() => send({ type: "remove_project", path: p.path })}
						/>
					))}
					{pinned.length === 0 && (
						<div className="panel-empty">{t("workspacesEmpty")}</div>
					)}
					{recent.length > 0 && (
						<div className="project-subhead">{t("recentProjects")}</div>
					)}
					{recent.map((p) => (
						<ProjectRow
							key={p.path}
							p={p}
							active={currentCwd === p.path}
							onOpen={() => {
								if (currentCwd !== p.path) send({ type: "set_cwd", path: p.path });
							}}
							actTitle={t("pinWorkspace")}
							actIcon={<FiBookmark />}
							onAct={() => send({ type: "add_project", path: p.path })}
						/>
					))}
				</div>
			</div>
			{chat.conversations.length > 0 && (
				<div className="panel-convs">
					<div className="panel-section-title">{t("runningConversations")}</div>
					{chat.conversations.map((c) => {
						const active = chat.activeConversationId === c.id;
						return (
							<button
								type="button"
								key={c.id}
								className={`session-item ${active ? "active" : ""}`}
								title={c.title}
								onClick={() => {
									if (!active) send({ type: "switch_conversation", id: c.id });
								}}
							>
								<FiMessageSquare className="session-icon" />
								<span className="session-info">
									<span className="session-title">{c.title}</span>
									<span className="session-sub">
										{active
											? t("current")
											: t("messageCount", { n: c.messageCount })}
									</span>
								</span>
								{c.isStreaming && (
									<span className="conv-streaming" title={t("streaming")} />
								)}
							</button>
						);
					})}
					<div className="panel-section-divider" />
				</div>
			)}
			<div className="panel-sessions">
				<div className="panel-section-title">{t("historySessions")}</div>
				<div className="sessions-scroll">
					{sessions.length === 0 && (
						<div className="panel-empty">{t("noHistory")}</div>
					)}
					{sessions.map((s) => {
						const active = currentFile === s.path;
						return (
							<button
								type="button"
								key={s.path}
								className={`session-item ${active ? "active" : ""}`}
								title={s.path}
								onClick={() => {
									if (!active) send({ type: "switch_session", path: s.path });
								}}
							>
								<FiMessageSquare className="session-icon" />
								<span className="session-info">
									<span className="session-title">{displayName(s)}</span>
									<span className="session-sub">
										{active
											? t("current")
											: t("messageCount", { n: s.messageCount })}
										{s.source === "tui" && (
											<span className="session-src" title={t("tuiTip")}>
												TUI
											</span>
										)}
									</span>
								</span>
								<span className="session-time">
									{formatModified(s.modified)}
								</span>
							</button>
						);
					})}
				</div>
			</div>
		</aside>
	);
}