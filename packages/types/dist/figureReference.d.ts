export type FigureReference = {
    phrase: string;
    /** False for wording that also appears in self-contained questions; review rather than reject. */
    strong: boolean;
};
/** The first phrase that refers to an unseen figure/table/slide, strong matches first, or null. */
export declare function matchFigureReference(text: string | null | undefined): FigureReference | null;
/** Returns the first phrase that refers to an unseen figure/table/slide, or null. */
export declare function findFigureReference(text: string | null | undefined): string | null;
export declare const FIGURE_IMAGE_MIME_TYPES: readonly ["image/png", "image/jpeg", "image/gif", "image/webp"];
export declare const MAX_FIGURE_IMAGE_BYTES: number;
//# sourceMappingURL=figureReference.d.ts.map