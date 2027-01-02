// What the tests in a real Roam share: a Google with made-up mail, chats whose agents answer a script, and a mail
// account used as its people and agents use it.

import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { CredentialSignIn } from "@earendil-works/pi-roam/v1/auth";
import { inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { FileVaultKind } from "@earendil-works/pi-roam/v1/secrets";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	AgentConversation,
	AgentKind,
	SessionDefaultsKind,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	type PagePerson,
	type TestServer,
	testModelProvider,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { type AccountId, AccountKind } from "../contract.ts";
import { CLIENT_FILE, type GmailStandIn } from "./gmail-stand-in.ts";

/** The plugin as an install has it: `scripts/test.ts` runs the tests in such a copy. */
export const PLUGIN = fileURLToPath(new URL("../", import.meta.url));

export type World = {
	readonly t: TestServer;
	readonly owner: PagePerson;
	readonly pi: WorkspaceId;
	readonly google: GmailStandIn;
};

/** A code mode answer calling one of the mail tools and answering what it answers. */
export const toolCall = (tool: string, args: object): string =>
	callAnswer("codemode", { code: `return await tools.j10t__mail__account__${tool}(${JSON.stringify(args)});` });

/** The Pi's root place. */
export const piOf = (t: TestServer): Promise<WorkspaceId> =>
	t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);

/** Waits for Roam's vault, which a server makes just after its start. */
export async function vaultReady(t: TestServer): Promise<void> {
	const vault = await t.host.get(OneThing, { kind: FileVaultKind.name }, context);
	await until(vault.thing, (id) => id !== "", within("the vault", context));
}

/** Runs `work` as the owner, over a link signed in as them. */
export async function asOwner<A>({ t, owner }: World, work: (ctx: Ctx<PiRoamPrincipal>) => Promise<A>): Promise<A> {
	return (await t.client(owner, context)).root(work, context);
}

/** New chats start on a made-up model that gives `answers` in turn. */
export async function agentsAnswer(world: World, answers: readonly string[]): Promise<void> {
	const { t, owner, pi } = world;
	const provider = await testModelProvider(t, { workspace: pi, by: owner, script: answers }, context);
	const defaults = await until(
		(await t.host.get(OneThing, { kind: SessionDefaultsKind.name }, context)).thing,
		(id) => id !== "",
		within("Pi's session defaults", context),
	);
	await asOwner(world, async (ctx) => {
		const ref = await ctx.get(SessionDefaultsKind.contract, {
			workspace: pi,
			thing: ids.thing(defaults, SessionDefaultsKind),
		});
		await withTicks(ref, "edit")!.setFields(
			{ model: { provider, model: ids.model("faux-1"), thinking: "off" } },
			ctx,
		);
	});
}

/** A new chat of the owner's. */
export const newChat = ({ t, owner, pi }: World, name: string): Promise<SessionId> =>
	t.host.root(async (ctx) => {
		const { workspace } = await makeWorkspace(
			await ctx.get(Things, {}),
			SessionWorkspace,
			{ workspace: pi, name, input: {}, by: { kind: "person", person: owner.person } },
			ctx,
		);
		return sessionOf(workspace);
	}, context);

/** A chat as the place it is, by the same id. */
export const placeOf = (session: SessionId): WorkspaceId => session as unknown as WorkspaceId;

/** An account the owner makes in `place`, without a mailbox. */
export const newAccount = (world: World, place: WorkspaceId, name = "Gmail"): Promise<AccountId> =>
	asOwner(world, async (ctx) => {
		const at = withTicks(await ctx.get(Workspace, { workspace: place }), "make")!;
		const { thing } = await at.makeThing({ kind: AccountKind.name, name, input: {} }, ctx);
		return thing as string as AccountId;
	});

/** Signs an account's mailbox out and removes the account, so that nothing of it goes on. */
export const removeAccount = (
	world: World,
	at: { readonly place: WorkspaceId; readonly account: AccountId },
): Promise<void> =>
	asOwner(world, async (ctx) => {
		await (await settingsOf(at.place, at.account, ctx)).signOut({}, ctx);
		const holder = withTicks(await ctx.get(Workspace, { workspace: at.place }), "move")!;
		await holder.removeThing({ thing: at.account }, ctx);
	});

/** Runs `work` on an account as the owner at its settings. */
export const atSettings = <A>(
	world: World,
	{ place, account }: { readonly place: WorkspaceId; readonly account: AccountId },
	work: (edit: Awaited<ReturnType<typeof settingsOf>>, ctx: Ctx<PiRoamPrincipal>) => Promise<A>,
): Promise<A> => asOwner(world, async (ctx) => work(await settingsOf(place, account, ctx), ctx));

const settingsOf = async (workspace: WorkspaceId, thing: AccountId, ctx: Ctx<PiRoamPrincipal>) =>
	withTicks(await ctx.get(AccountKind.contract, { workspace, thing }), "edit")!;

/** The owner signs in as the steps say: pastes the client file if asked, allows it at Google, pastes the address. */
export const signIn = (
	world: World,
	at: { readonly place: WorkspaceId; readonly account: AccountId },
	file = CLIENT_FILE,
): Promise<{ readonly asked: readonly string[]; readonly failure: string | null }> =>
	atSettings(world, at, async (edit, ctx) => {
		const page = await ctx.get(CredentialSignIn, {});
		const attempt = await edit.startSignIn({ method: "gmail" }, ctx);
		const asked: string[] = [];
		let answered: string | undefined;
		for (;;) {
			const now = (await until(
				page.attempt,
				(value) =>
					value?.attempt === attempt &&
					(value.status !== "working" || (value.prompt !== null && value.prompt.prompt !== answered)),
				within("the sign-in's next step", ctx),
			))!;
			if (now.status === "ended")
				return {
					asked,
					failure: now.failure.said.kind === "theirs" ? now.failure.said.text : now.failure.said.key,
				};
			if (now.status === "done") {
				await edit.signIn({ attempt }, ctx);
				return { asked, failure: null };
			}
			const prompt = now.prompt!;
			asked.push(prompt.type);
			answered = prompt.prompt;
			const address = now.notices.find((notice) => notice.type === "auth_url");
			await page.answer(
				{ prompt: prompt.prompt, value: prompt.type === "secret" ? file : world.google.allows(address!.url) },
				ctx,
			);
		}
	});

/** The owner gives Proton Mail's account what Bridge shows them. */
export const signInToProton = (
	world: World,
	at: { readonly place: WorkspaceId; readonly account: AccountId },
	{ user, password }: { readonly user: string; readonly password: string },
): Promise<{ readonly failure: string | null }> =>
	atSettings(world, at, async (edit, ctx) => {
		const page = await ctx.get(CredentialSignIn, {});
		const attempt = await edit.startSignIn({ method: "proton" }, ctx);
		for (const [type, value] of [
			["text", user],
			["secret", password],
		] as const) {
			const now = (await until(
				page.attempt,
				(state) => state?.attempt === attempt && state.status === "working" && state.prompt?.type === type,
				within("Bridge's question", ctx),
			))!;
			await page.answer(
				{ prompt: now.status === "working" ? now.prompt!.prompt : (undefined as never), value },
				ctx,
			);
		}
		const ended = (await until(
			page.attempt,
			(state) => state?.attempt === attempt && state.status !== "working",
			within("the end of the sign-in", ctx),
		))!;
		if (ended.status === "ended")
			return { failure: ended.failure.said.kind === "theirs" ? ended.failure.said.text : ended.failure.said.key };
		await edit.signIn({ attempt }, ctx);
		return { failure: null };
	});

/** The owner says `text` in a chat; answers what the chat holds once its agent is done. */
export async function say(world: World, session: SessionId, text: string): Promise<string> {
	const before = (await entriesOf(world, session, () => true)).length;
	await asOwner(world, async (ctx) => {
		const feed = await mainFeed(session, ctx);
		await withTicks(feed, "send")!.submit({ parts: [text], whenBusy: "followUp", requestId: uuidv7() }, ctx);
	});
	const entries = await entriesOf(world, session, (all) => all.length > before + 1 && hasAnswered(all));
	return JSON.stringify(entries.slice(before));
}

/** What the plugin told a chat, once it is `count` messages and each is answered. */
export async function toldIn(world: World, session: SessionId, count: number): Promise<readonly string[]> {
	const told = (entries: readonly EntryRecord[]): readonly EntryRecord[] =>
		entries.filter((entry) => {
			const author = inputAuthor(entry);
			return author?.kind === "plugin" && author.plugin === "j10t.mail";
		});
	const entries = await entriesOf(
		world,
		session,
		(all) => told(all).length >= count && (count === 0 || hasAnswered(all)),
	);
	return told(entries).map((entry) => JSON.stringify(entry));
}

/** Whether the newest entry is an agent's words, and not a tool it calls. */
const hasAnswered = (entries: readonly EntryRecord[]): boolean => {
	const last = entries.at(-1);
	return last?.kind === "pi.assistant" && !JSON.stringify(last).includes('"type":"toolCall"');
};

const entriesOf = (
	world: World,
	session: SessionId,
	test: (entries: readonly EntryRecord[]) => boolean,
): Promise<readonly EntryRecord[]> =>
	asOwner(world, async (ctx) => {
		const view = (await until(
			withTicks(await mainFeed(session, ctx), "read")!.view,
			(value) => test((value as ConversationView | null)?.entries ?? []),
			within("the chat", ctx),
		)) as ConversationView | null;
		return view?.entries ?? [];
	});

async function mainFeed(session: SessionId, ctx: Ctx<PiRoamPrincipal>) {
	const workspace = placeOf(session);
	const things = await ctx.get(ThingsList, { workspace, kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent's row", ctx))).rows;
	const agent = await ctx.get(AgentKind.contract, { workspace, thing: idOf(AgentKind, row!)! });
	const main = (await until(agent.main, (key) => key !== null, within("the agent's main", ctx)))!;
	return ctx.get(AgentConversation, { session, conversation: main });
}
