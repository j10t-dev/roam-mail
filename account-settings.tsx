// A mail account's settings: its mailbox, what agents may do to emails, and the chat that is told of new ones. A reader
// sees them; an Editor changes them.

import { Button, Field, Stack, TextArea } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import {
	ActionRow,
	CloseIcon,
	ErrorLine,
	KeyIcon,
	LogoutIcon,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { SignInForm } from "@earendil-works/pi-roam/v1/web/auth";
import { useMemo, useState } from "react";
import { ACCOUNT_FLOW, type AccountKind } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the settings read of the account. */
export const ACCOUNT_READ = ["view"] as const;

type Props = ThingSettingsProps<typeof AccountKind, typeof ACCOUNT_READ>;

export function AccountSettings({ thing, held, readOnly }: Props) {
	const edit = readOnly ? undefined : held.can.edit;
	const { view } = held.data;
	return (
		<Stack align="stretch" gap="medium">
			<MailboxPart thing={thing} view={view} edit={edit} />
			{view.signedIn ? (
				<>
					<SortingPart view={view} edit={edit} />
					<TellingPart view={view} edit={edit} />
				</>
			) : null}
		</Stack>
	);
}

type View = Props["held"]["data"]["view"];
type Edit = Props["held"]["can"]["edit"];
type PartProps = { readonly view: View; readonly edit: Edit };

function MailboxPart({ thing, view: { signedIn, service }, edit }: PartProps & { readonly thing: Props["thing"] }) {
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
						onDone={(attempt) => void action.run((ctx) => edit.signIn({ attempt }, ctx))}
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

function SortingPart({ view: { mayChange, labels }, edit }: PartProps) {
	const { t } = useMessages(messages);
	const switching = useAction(edit);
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
		<Stack align="stretch" gap="xSmall">
			<RowHeading>{t("sorting")}</RowHeading>
			<RowList>
				<SwitchRow
					checked={mayChange}
					data={{ "data-mail-may-change": "" }}
					description={mayChange ? t("mayChangeOn") : t("mayChangeOff")}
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
		</Stack>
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
