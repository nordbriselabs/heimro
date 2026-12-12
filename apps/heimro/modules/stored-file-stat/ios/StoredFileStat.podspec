# The local Expo module `StoredFileStat` (ADR-0015). Autolinking finds it in `apps/heimro/modules/`.
# It depends only on ExpoModulesCore; the module has no package.json, so the version is fixed here.
Pod::Spec.new do |s|
  s.name           = 'StoredFileStat'
  s.version        = '1.0.0'
  s.summary        = 'lstat without following links and realpath for Wallory (ADR-0015)'
  s.description    = 'Local Expo module of Wallory: lstat(2) without following links and realpath(3), every error except ENOENT thrown.'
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

  # lstat is a "required reason" API: the pod ships its own privacy manifest, as expo-file-system
  # does. app.json `expo.ios.privacyManifests` repeats the entry, because a statically linked
  # pod's manifest is not always merged (ADR-0015, section 5).
  s.resource_bundles = { 'StoredFileStat_privacy' => ['PrivacyInfo.xcprivacy'] }

  s.source_files = '**/*.swift'
end
