const tagged = <Tag extends string>(tag: Tag) =>
	class extends Error {
		readonly _tag: Tag = tag;
	};

/**
 * Raised when a widget is missing.
 *
 * @since 1.1.0
 */
export class WidgetError extends tagged("@acme/widgets/WidgetError") {}
