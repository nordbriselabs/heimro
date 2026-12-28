# The local Expo module `DocumentPicker` (ADR-0044, "Fallback"). Autolinking finds it in
# `apps/heimro/modules/`. It depends only on ExpoModulesCore and frameworks of the iOS SDK; the
# module has no package.json, so the version is fixed here.
Pod::Spec.new do |s|
  s.name           = 'DocumentPicker'
  s.version        = '1.0.0'
  s.summary        = 'Opens the file dialog of the system for Heimro (ADR-0044)'
  s.description    = 'Local Expo module of Heimro: presents UIDocumentPickerViewController and moves the copy the system made of the picked file into the cache folder of the app, every error thrown with a fixed message.'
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
  s.frameworks = 'UIKit', 'UniformTypeIdentifiers'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }

  # No privacy manifest: the module calls no "required reason" API (it reads neither file times nor
  # `stat`), unlike StoredFileStat and DocumentViewer.
  s.source_files = '**/*.swift'
end
