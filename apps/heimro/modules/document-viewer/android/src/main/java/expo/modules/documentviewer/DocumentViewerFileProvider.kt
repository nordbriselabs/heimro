package expo.modules.documentviewer

import androidx.core.content.FileProvider

/**
 * The module's own provider (ADR-0060 §5): a subclass, so its manifest entry cannot merge with the
 * one of another library. It serves only `<cache>/document-out/` (`res/xml/document_viewer_paths.xml`).
 */
class DocumentViewerFileProvider : FileProvider()
