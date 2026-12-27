# The local Expo module `DocumentViewer` (ADR-0060 §5). Autolinking finds it in
# `apps/heimro/modules/`. It depends only on ExpoModulesCore and QuickLook from the iOS SDK; the
# module has no package.json, so the version is fixed here.
Pod::Spec.new do |s|
  s.name           = 'DocumentViewer'
  s.version        = '1.0.0'
  s.summary        = 'Shows the one-time copy of a PDF in Quick Look for Heimro (ADR-0060)'
  s.description    = 'Local Expo module of Heimro: checks the path of a PDF copy and presents it with QLPreviewController, every error thrown with a fixed message.'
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
  s.frameworks = 'QuickLook'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }

  # lstat and fstat are "required reason" APIs: the pod ships its own privacy manifest, as
  # StoredFileStat does (ADR-0015, section 5). app.json already holds the same entry.
  s.resource_bundles = { 'DocumentViewer_privacy' => ['PrivacyInfo.xcprivacy'] }

  s.source_files = '**/*.swift'
end
