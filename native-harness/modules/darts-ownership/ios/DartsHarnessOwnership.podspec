Pod::Spec.new do |s|
  s.name = 'DartsHarnessOwnership'
  s.version = '1.0.0'
  s.summary = 'Synthetic SQLite ownership harness'
  s.description = s.summary
  s.license = { :type => 'MIT' }
  s.author = 'DartsTracker'
  s.homepage = 'https://github.com/kondzio127/DartsTracker'
  s.source = { :git => s.homepage }
  s.platform = :ios, '16.4'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
