#import <Foundation/Foundation.h>
#include <node_api.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <string>

#ifndef SF_DATALESS
#define SF_DATALESS 0x40000000
#endif

#ifndef IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES
#define IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES 3
#endif

#ifndef IOPOL_MATERIALIZE_DATALESS_FILES_OFF
#define IOPOL_MATERIALIZE_DATALESS_FILES_OFF 1
#endif

static bool ReadUtf8Arg(napi_env env, napi_value val, std::string* out) {
  size_t len = 0;
  if (napi_get_value_string_utf8(env, val, nullptr, 0, &len) != napi_ok) {
    return false;
  }
  out->resize(len);
  size_t copied = 0;
  if (napi_get_value_string_utf8(env, val, out->data(), len + 1, &copied) != napi_ok) {
    return false;
  }
  return true;
}

static napi_value IsDataless(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);

  std::string pathStr;
  if (argc < 1 || !ReadUtf8Arg(env, args[0], &pathStr)) {
    napi_throw_type_error(env, nullptr, "isDataless(path) requires a string path");
    return nullptr;
  }

  struct stat st;
  bool dataless = false;
  if (lstat(pathStr.c_str(), &st) == 0) {
    dataless = ((st.st_flags & SF_DATALESS) != 0) && (st.st_blocks == 0);
  }

  napi_value result;
  napi_get_boolean(env, dataless, &result);
  return result;
}

static napi_value DisableDatalessMaterializationForThread(napi_env env, napi_callback_info info) {
  (void)info;
  int rc = setiopolicy_np(
      IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES,
      IOPOL_SCOPE_THREAD,
      IOPOL_MATERIALIZE_DATALESS_FILES_OFF);

  napi_value result;
  napi_get_boolean(env, rc == 0, &result);
  return result;
}

static napi_value CoordinatedReplace(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);

  std::string stagingStr, targetStr;
  if (argc < 2 || !ReadUtf8Arg(env, args[0], &stagingStr) || !ReadUtf8Arg(env, args[1], &targetStr)) {
    napi_throw_type_error(env, nullptr, "coordinatedReplace(stagingPath, targetPath) requires two string paths");
    return nullptr;
  }

  @autoreleasepool {
    NSURL* stagingURL = [NSURL fileURLWithPath:[NSString stringWithUTF8String:stagingStr.c_str()]];
    NSURL* targetURL = [NSURL fileURLWithPath:[NSString stringWithUTF8String:targetStr.c_str()]];
    NSFileCoordinator* coordinator = [[NSFileCoordinator alloc] initWithFilePresenter:nil];

    NSError* coordError = nil;
    __block NSError* opError = nil;

    [coordinator coordinateWritingItemAtURL:targetURL
                                    options:NSFileCoordinatorWritingForReplacing
                                      error:&coordError
                                 byAccessor:^(NSURL* newURL) {
      NSFileManager* fm = [NSFileManager defaultManager];
      if ([fm fileExistsAtPath:newURL.path]) {
        [fm replaceItemAtURL:newURL
               withItemAtURL:stagingURL
              backupItemName:nil
                     options:0
            resultingItemURL:nil
                       error:&opError];
      } else {
        [fm createDirectoryAtURL:[newURL URLByDeletingLastPathComponent]
     withIntermediateDirectories:YES
                      attributes:nil
                           error:&opError];
        if (!opError) {
          [fm moveItemAtURL:stagingURL toURL:newURL error:&opError];
        }
      }
    }];

    NSError* finalErr = coordError ? coordError : opError;
    if (finalErr) {
      napi_throw_error(env, nullptr, [[finalErr localizedDescription] UTF8String]);
      return nullptr;
    }
  }

  napi_value undef;
  napi_get_undefined(env, &undef);
  return undef;
}

static napi_value CoordinatedMove(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);

  std::string srcStr, dstStr;
  if (argc < 2 || !ReadUtf8Arg(env, args[0], &srcStr) || !ReadUtf8Arg(env, args[1], &dstStr)) {
    napi_throw_type_error(env, nullptr, "coordinatedMove(srcPath, dstPath) requires two string paths");
    return nullptr;
  }

  @autoreleasepool {
    NSURL* srcURL = [NSURL fileURLWithPath:[NSString stringWithUTF8String:srcStr.c_str()]];
    NSURL* dstURL = [NSURL fileURLWithPath:[NSString stringWithUTF8String:dstStr.c_str()]];
    NSFileCoordinator* coordinator = [[NSFileCoordinator alloc] initWithFilePresenter:nil];

    NSError* coordError = nil;
    __block NSError* opError = nil;

    [coordinator coordinateWritingItemAtURL:srcURL
                                    options:NSFileCoordinatorWritingForMoving
                           writingItemAtURL:dstURL
                                    options:NSFileCoordinatorWritingForReplacing
                                      error:&coordError
                                 byAccessor:^(NSURL* newSrcURL, NSURL* newDstURL) {
      NSFileManager* fm = [NSFileManager defaultManager];
      // A move never replaces what is already there. attributesOfItemAtPath does not follow links, so a dangling
      // link counts as occupied; moveItemAtURL itself also fails on an entry that appears after this check.
      if ([fm attributesOfItemAtPath:newDstURL.path error:nil] != nil) {
        NSString* message =
            [NSString stringWithFormat:@"Refusing to move over an existing file: %@", newDstURL.path];
        opError = [NSError errorWithDomain:NSCocoaErrorDomain
                                      code:NSFileWriteFileExistsError
                                  userInfo:@{NSLocalizedDescriptionKey : message}];
        return;
      }
      [fm createDirectoryAtURL:[newDstURL URLByDeletingLastPathComponent]
   withIntermediateDirectories:YES
                    attributes:nil
                         error:&opError];
      if (!opError && [fm moveItemAtURL:newSrcURL toURL:newDstURL error:&opError]) {
        [coordinator itemAtURL:newSrcURL didMoveToURL:newDstURL];
      }
    }];

    NSError* finalErr = coordError ? coordError : opError;
    if (finalErr) {
      napi_throw_error(env, nullptr, [[finalErr localizedDescription] UTF8String]);
      return nullptr;
    }
  }

  napi_value undef;
  napi_get_undefined(env, &undef);
  return undef;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"isDataless", nullptr, IsDataless, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"disableDatalessMaterializationForThread", nullptr, DisableDatalessMaterializationForThread,
       nullptr, nullptr, nullptr, napi_default, nullptr},
      {"coordinatedReplace", nullptr, CoordinatedReplace, nullptr, nullptr, nullptr, napi_default,
       nullptr},
      {"coordinatedMove", nullptr, CoordinatedMove, nullptr, nullptr, nullptr, napi_default,
       nullptr},
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
