// A mail account's settings: its mailbox, what agents may do to emails and with which labels, and the chat that is told
// of new ones. A reader sees them; an Editor changes them.

import { Button, Field, Stack, TextArea } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import {
	ActionRow,
	CheckRow,
	CloseIcon,
	ErrorLine,
	KeyIcon,
	LogoutIcon,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { SignInForm } from "@earendil-works/pi-roam/v1/web/auth";
import { useEffect, useMemo, useState } from "react";
import { ACCOUNT_FLOW, type AccountKind, LABELS_MAX } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the settings read of the account. */
export const ACCOUNT_READ = ["view", "moveRule"] as const;

const WHOLE = { whiteSpace: "normal", overflowWrap: "anywhere" } as const;

/** A longer list of labels shows only the allowed ones until a person asks for all. */
const LABELS_UNFOLDED = 12;

type Props = ThingSettingsProps<typeof AccountKind, typeof ACCOUNT_READ>;

export function AccountSettings({ thing, held, readOnly }: Props) {
	const edit = readOnly ? undefined : held.can.edit;
	const { view, moveRule } = held.data;
	// A new sign-in may read what the one before couldn't, so the sorting part reads the mailbox anew.
	const [signIns, setSignIns] = useState(0);
	return (
		<Stack align="stretch" gap="medium">
			<MailboxPart thing={thing} view={view} edit={edit} onSignedIn={() => setSignIns((count) => count + 1)} />
			{view.signedIn ? (
				<>
					<SortingPart key={signIns} view={view} moveRule={moveRule} edit={edit} />
					<TellingPart view={view} edit={edit} />
				</>
			) : null}
		</Stack>
	);
}

type View = Props["held"]["data"]["view"];
type Edit = Props["held"]["can"]["edit"];
type Rule = Props["held"]["data"]["moveRule"];
type PartProps = { readonly view: View; readonly edit: Edit };

function MailboxPart({
	thing,
	view: { signedIn, service },
	edit,
	onSignedIn,
}: PartProps & { readonly thing: Props["thing"]; readonly onSignedIn: () => void }) {
	const { t } = useMessages(messages);
	const action = useAction(edit);
	const forThing = useMemo(
		() => ({
			thing,
			start: async (method: string, context: Context): Promise<AttemptId> => edit!.startSignIn({ method }, context),
		}),
		[thing, edit],
	);
	return (
		<Stack align="stretch" gap="xSmall">
			<RowNote data={{ "data-mail-mailbox": signedIn ? "connected" : "none" }}>
				{signedIn ? t("signedIn") : t("signedOut")}
			</RowNote>
			{edit === undefined ? null : (
				<>
					<SignInForm
						flow={ACCOUNT_FLOW}
						forThing={forThing}
						Icon={KeyIcon}
						label={signedIn ? t("signInAgain") : t("signIn")}
						// Someone who signs in again stays with their mail service.
						methods={service === null ? undefined : [service]}
						name={service === "proton" ? "Proton Mail Bridge" : "Google"}
						onDone={(attempt) => void action.run((ctx) => edit.signIn({ attempt }, ctx)).then(onSignedIn)}
						press="row"
					/>
					{signedIn ? (
						<RowList>
							<ActionRow
								danger
								disabled={action.pending}
								Icon={LogoutIcon}
								label={t("signOut")}
								onChoose={() => void action.run((ctx) => edit.signOut({}, ctx))}
							/>
						</RowList>
					) : null}
					<ErrorLine text={action.error} />
				</>
			)}
		</Stack>
	);
}

function SortingPart({ view: { mayChange, labels }, moveRule, edit }: PartProps & { readonly moveRule: Rule }) {
	const { t } = useMessages(messages);
	const switching = useAction(edit);
	const on = moveRule === null ? t("mayChangeOn") : t("mayChangeOnMove");
	return (
		<Stack align="stretch" gap="xSmall">
			<RowHeading>{t("sorting")}</RowHeading>
			<RowList>
				<SwitchRow
					checked={mayChange}
					data={{ "data-mail-may-change": "" }}
					description={mayChange ? on : t("mayChangeOff")}
					disabled={switching.pending}
					label={t("mayChange")}
					onChange={
						edit === undefined
							? undefined
							: (on: boolean) => void switching.run((ctx) => edit.setMayChange({ mayChange: on }, ctx))
					}
				/>
			</RowList>
			<ErrorLine text={switching.error} />
			<LabelsPart labels={labels} edit={edit} />
			<MovePart labels={labels} rule={moveRule} edit={edit} />
		</Stack>
	);
}

type Labels = View["labels"];

/** The labels agents may give: ticked in the mailbox's own list, and typed where that can't be had. */
function LabelsPart({ labels, edit }: { readonly labels: Labels; readonly edit: Edit }) {
	const { t } = useMessages(messages);
	const mailbox = useMailboxLabels(edit);
	if (edit === undefined || mailbox.kind === "unreadable")
		return (
			<>
				<ErrorLine text={mailbox.kind === "unreadable" ? t("labelsUnreadable", mailbox.why) : undefined} />
				<TypedLabels labels={labels} edit={edit} />
			</>
		);
	if (mailbox.kind === "reading") return <RowNote>{t("labelsReading")}</RowNote>;
	return <TickedLabels labels={labels} there={mailbox.names} edit={edit} />;
}

type MailboxLabels =
	| { readonly kind: "reading" }
	| { readonly kind: "read"; readonly names: readonly string[] }
	| { readonly kind: "unreadable"; readonly why: string };

/** The labels the mailbox has, asked for once when the settings open; only someone who may change them asks. */
function useMailboxLabels(edit: Edit): MailboxLabels {
	const { overlap } = useAction(edit);
	const [found, setFound] = useState<MailboxLabels>({ kind: "reading" });
	useEffect(() => {
		if (edit === undefined) return;
		void overlap((ctx) => edit.mailboxLabels({}, ctx)).then((result) =>
			setFound(
				result.kind === "done"
					? { kind: "read", names: result.value.labels }
					: { kind: "unreadable", why: result.error },
			),
		);
	}, [edit, overlap]);
	return found;
}

function TickedLabels({
	labels,
	there,
	edit,
}: {
	readonly labels: Labels;
	readonly there: readonly string[];
	readonly edit: NonNullable<Edit>;
}) {
	const { t } = useMessages(messages);
	const saving = useAction(edit);
	// Allowed ones first, then by name, as it was when the list opened: no row moves under a finger.
	const [opened] = useState(() => ({
		allowed: labels,
		order: [...labels, ...there.filter((name) => !labels.includes(name)).toSorted((a, b) => a.localeCompare(b))],
	}));
	const [unfolded, setUnfolded] = useState(false);
	// An allowed label the mailbox lost stays listed, until a person unticks it.
	const offered = [...new Set([...opened.order, ...labels])].filter(
		(name) => there.includes(name) || labels.includes(name),
	);
	const shown =
		unfolded || offered.length <= LABELS_UNFOLDED
			? offered
			: offered.filter((name) => labels.includes(name) || opened.allowed.includes(name));
	const isFull = labels.length >= LABELS_MAX;
	const allow = (next: string[]): void => void saving.run((ctx) => edit.setLabels({ labels: next }, ctx));
	if (offered.length === 0) return <RowNote>{t("labelsNone")}</RowNote>;
	return (
		<>
			<RowNote>{t("labelsTicked")}</RowNote>
			{isFull ? <RowNote data={{ "data-mail-labels-full": "" }}>{t("labelsFull", LABELS_MAX)}</RowNote> : null}
			<RowList>
				{shown.map((name) => (
					<CheckRow
						checked={labels.includes(name)}
						data={{ "data-mail-label": name }}
						description={there.includes(name) ? undefined : t("labelGone")}
						disabled={saving.pending || (isFull && !labels.includes(name))}
						key={name}
						// A label's name is read whole, on as many lines as it takes.
						label={<span style={WHOLE}>{name}</span>}
						onChange={(on: boolean) => allow(on ? [...labels, name] : labels.filter((each) => each !== name))}
					/>
				))}
				{shown.length === offered.length ? null : (
					<ActionRow
						data={{ "data-mail-all-labels": "" }}
						label={t("labelsAll", offered.length)}
						onChoose={() => setUnfolded(true)}
					/>
				)}
			</RowList>
			<ErrorLine text={saving.error} />
		</>
	);
}

function TypedLabels({ labels, edit }: { readonly labels: Labels; readonly edit: Edit }) {
	const { t } = useMessages(messages);
	const saving = useAction(edit);
	const stored = labels.join("\n");
	// What the person typed and the server hasn't taken; none: the field shows the labels as they are.
	const [typed, setTyped] = useState<string>();
	const save = async (): Promise<void> => {
		if (edit === undefined || typed === undefined) return;
		const names = typed
			.split("\n")
			.map((name) => name.trim())
			.filter((name) => name !== "");
		const result = await saving.run((ctx) => edit.setLabels({ labels: names }, ctx));
		if (result.kind === "done") setTyped(undefined);
	};
	return (
		<>
			<Field.Root>
				<Field.Label>{t("labels")}</Field.Label>
				<TextArea
					data-mail-labels=""
					disabled={edit === undefined || saving.pending}
					onValueChange={(value: string) => setTyped(value === stored ? undefined : value)}
					rows={Math.max(3, labels.length)}
					value={typed ?? stored}
				/>
			</Field.Root>
			{typed === undefined ? null : (
				<Stack align="start">
					<Button data-mail-save="" onClick={() => void save()} pending={saving.pending}>
						{t("save")}
					</Button>
				</Stack>
			)}
			<ErrorLine text={saving.error} />
		</>
	);
}

/** The one move between two allowed labels: two picks, stored once both are made. */
function MovePart({ labels, rule, edit }: { readonly labels: Labels; readonly rule: Rule; readonly edit: Edit }) {
	const { t } = useMessages(messages);
	const saving = useAction(edit);
	// A label to take off, picked while the one to give isn't yet.
	const [picked, setPicked] = useState<string>();
	const half = picked !== undefined && labels.includes(picked) ? picked : undefined;
	const from = half ?? rule?.from ?? "";
	const to = half === undefined ? (rule?.to ?? "") : "";
	if (labels.length < 2) return null;

	const store = async (next: Rule): Promise<void> => {
		if (edit === undefined) return;
		const result = await saving.run((ctx) => edit.setMoveRule({ rule: next }, ctx));
		if (result.kind === "done" && next !== null) setPicked(undefined);
	};
	const pickFrom = (name: string): void => {
		// The other end stays as long as it is another label.
		if (name !== "" && rule !== null && rule.to !== name) return void store({ from: name, to: rule.to });
		setPicked(name === "" ? undefined : name);
		if (rule !== null) void store(null);
	};
	const option = (name: string) => ({ value: name, label: name });
	return (
		<>
			<RowNote data={{ "data-mail-move": rule === null ? "off" : "on" }}>
				{rule === null ? t("moveOff") : t("moveOn", rule.from, rule.to)}
			</RowNote>
			<RowList>
				<PickRow
					data={{ "data-mail-move-from": "" }}
					label={t("moveFrom")}
					onPick={edit === undefined ? undefined : pickFrom}
					options={[{ value: "", label: t("moveNone") }, ...labels.map(option)]}
					value={from}
				/>
				{from === "" ? null : (
					<PickRow
						data={{ "data-mail-move-to": "" }}
						label={t("moveTo")}
						onPick={edit === undefined ? undefined : (name: string) => void store({ from, to: name })}
						options={labels.filter((name) => name !== from).map(option)}
						placeholder={t("moveChoose")}
						value={to}
					/>
				)}
			</RowList>
			<ErrorLine text={saving.error} />
		</>
	);
}

function TellingPart({ view: { watching }, edit }: PartProps) {
	const { t } = useMessages(messages);
	const action = useAction(edit);
	return (
		<Stack align="stretch" gap="xSmall">
			<RowHeading>{t("telling")}</RowHeading>
			<RowNote>
				{watching === null ? t("notWatching") : t("watching", new Date(watching.checkedAt).toLocaleString())}
			</RowNote>
			{watching?.trouble == null ? null : <ErrorLine text={t("trouble", watching.trouble)} />}
			{watching === null || edit === undefined ? null : (
				<RowList>
					<ActionRow
						data={{ "data-mail-stop": "" }}
						disabled={action.pending}
						Icon={CloseIcon}
						label={t("stopTelling")}
						onChoose={() => void action.run((ctx) => edit.unwatch({}, ctx))}
					/>
				</RowList>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}
