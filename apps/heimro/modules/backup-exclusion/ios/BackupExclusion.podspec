# The local Expo module `BackupExclusion` (ADR-0039). Autolinking finds it in `apps/heimro/modules/`.
# It depends only on ExpoModulesCore; the module has no package.json, so the version is fixed here.
Pod::Spec.new do |s|
  s.name           = 'BackupExclusion'
  s.version        = '1.0.0'
  s.summary        = 'Excludes the backup folders of Wallory from the iOS device backup (ADR-0039)'
  s.description    = 'Local Expo module of Wallory: sets and reads isExcludedFromBackup on a folder, every error thrown with a fixed message.'
  s.author         = 'Nordbrise Labs'
  s.homepage       = 'https://github.com/nordbriselabs/heimro'
  s.license        = { :type => 'PolyForm-Noncommercial-1.0.0', :file => '../../../../../LICENSE' }
  s.platforms      = {
    :ios => '16.4'
  }
  s.swift_version  = '5.9'
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }

  # No privacy manifest: the module uses no "required reason" API (no stat, no timestamp key).

  s.source_files = '**/*.swift'
end
