// Release builds carry no device self-test (#205): the real function lives in `src/debug/`, which
// Gradle compiles into the debug variant only. This stub registers nothing, so the release module
// has its two functions `lstat` and `realpath` alone (ADR-0015).
package expo.modules.storedfilestat

import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import java.io.File

/** Adds nothing: release builds have no self-test functions. */
@Suppress("UNUSED_PARAMETER")
internal fun ModuleDefinitionBuilder.selfTestFunctions(cacheDirectory: () -> File) = Unit
