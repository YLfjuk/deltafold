import { Editor } from "@pierre/diffs/edit";
import { EditProvider, File, MultiFileDiff } from "@pierre/diffs/react";
import type { EditorFactory } from "@pierre/diffs/react";

// Keep the editor on the site's dark code surface, hide the duplicate filename header,
// and reuse rendered tokens when switching into edit mode.
const editableOptions = {
	useTokenTransformer: true,
	disableFileHeader: true,
	themeType: "dark" as const,
	unsafeCSS:
		":host, [data-diffs], [data-file] { --diffs-bg: var(--code); --diffs-dark-bg: var(--code); --diffs-light-bg: var(--code); }",
};

const createEditor: EditorFactory<undefined, undefined> = (type, options, editStateKey) =>
	new Editor(type, options, editStateKey);

type Props = {
	path: string;
	/** The file's original contents, or undefined for a new file. */
	oldContents: string | undefined;
	/** The file's current contents, or undefined for a deleted file. */
	newContents: string | undefined;
	isEditing: boolean;
	/** Shows the diff against the original instead of the file. */
	showsChanges: boolean;
	/** Reports unsaved contents while the user types. */
	onEditChange: (path: string, contents: string) => void;
	/** Saves the edited contents, or rejects them to restore the file. */
	onEditComplete: (path: string, contents: string | undefined) => "accept" | "reject";
};

/** Shows a file, or its diff against the original, and edits it in place. */
export function FileView(props: Props) {
	const {
		path,
		oldContents,
		newContents,
		isEditing,
		showsChanges,
		onEditChange,
		onEditComplete,
	} = props;

	return (
		<EditProvider createEditor={createEditor}>
			{showsChanges ? (
				<MultiFileDiff
					key={path}
					edit={isEditing}
					options={editableOptions}
					oldFile={{ name: path, contents: oldContents ?? "" }}
					newFile={{ name: path, contents: newContents ?? "" }}
					onEditChange={(event) => onEditChange(path, event.file.contents)}
					onEditComplete={(event) =>
						onEditComplete(event.newFile?.name ?? path, event.newFile?.contents)
					}
				/>
			) : (
				<File
					key={path}
					// A deleted file shows its last contents and cannot be edited.
					edit={isEditing && newContents !== undefined}
					options={editableOptions}
					file={{ name: path, contents: newContents ?? oldContents ?? "" }}
					onEditChange={(event) => onEditChange(event.file.name, event.file.contents)}
					onEditComplete={(event) => onEditComplete(event.file.name, event.file.contents)}
				/>
			)}
		</EditProvider>
	);
}
