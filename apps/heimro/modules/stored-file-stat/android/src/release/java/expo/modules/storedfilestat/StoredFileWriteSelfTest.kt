// Release builds carry no write self-test (ADR-0040 §5): the real function lives in `src/debug/`,
// which Gradle compiles into the debug variant only. This stub registers nothing.
package expo.modules.storedfilestat

import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import java.io.File

/** Adds nothing: release builds have no write self-test functions. */
@Suppress("UNUSED_PARAMETER")
internal fun ModuleDefinitionBuilder.writeSelfTestFunctions(cacheDirectory: () -> File) = Unit
