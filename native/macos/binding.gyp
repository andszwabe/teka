{
  "targets": [
    {
      "target_name": "teka_macos",
      "conditions": [
        [
          "OS=='mac'",
          {
            "sources": ["teka_macos.mm"],
            "xcode_settings": {
              "CLANG_ENABLE_OBJC_ARC": "YES",
              "MACOSX_DEPLOYMENT_TARGET": "13.0",
              "OTHER_CPLUSPLUSFLAGS": ["-std=c++17", "-ObjC++"]
            },
            "link_settings": {
              "libraries": ["-framework Foundation"]
            }
          }
        ]
      ]
    }
  ]
}
