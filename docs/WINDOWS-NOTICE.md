# Windows 오프라인 배포에 포함된 구성요소

- CPython 3.13.17 x64는 Python.org가 배포한 Windows 임베디드 ZIP 원본이다. `licenses/CPython/LICENSE.txt`에 PSF와 포함 구성요소의 라이선스 원문이 있다. `vendor/`의 원본 ZIP과 카탈로그, 저작권 고지를 함께 보존한다. [Python.org 배포 파일과 SHA-256](https://www.python.org/downloads/release/python-31317/)
- `vcruntime140.dll`, `vcruntime140_1.dll`은 같은 CPython ZIP의 Microsoft Distributable Code다. Win32 앱 로컬에 원본 그대로 포함한다. 외부 수령자나 재배포자에게 전달할 때는 CPython 라이선스의 Windows 추가 조건에 따라 Microsoft와 동등한 보호 수준의 약관에 동의하도록 해야 한다. 부서 배포 담당자는 전달 전 재배포 자격과 조건을 확인한다. [Microsoft 재배포 조건](https://learn.microsoft.com/cpp/windows/redistributing-visual-cpp-files)
- UCRT는 지원하는 Windows 이미지가 제공하는 시스템 구성요소를 사용한다. 설치 과정에서 Windows 파일이나 시스템 런타임을 설치하지 않는다. [CPython Windows 문서](https://docs.python.org/3.13/using/windows.html#the-embeddable-package)
- OpenSSL DLL, SQLite DLL, libffi DLL과 `.pyd` 확장도 CPython ZIP의 원본이다. 파일별 해시는 `requirements-windows.lock.json`에 있다.
- WebView2 SDK 1.0.2592.51은 Microsoft가 서명한 NuGet 원본이다. x64 로더와 .NET Framework Core·WinForms 어셈블리를 사용하며 SDK의 라이선스와 NOTICE를 `vendor/pulse/SDK-LICENSE.txt`, `vendor/pulse/SDK-NOTICE.txt`에 보존한다. [Microsoft NuGet 패키지](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.2592.51)
- WebView2 Fixed Version Runtime 158.0.4370.61 x64는 SDK와 별도의 Microsoft CAB다. 각 공식 주소와 SHA-256은 `pulse-webview.lock.json`에 고정했다. ZIP은 CAB의 전체 디렉터리와 동봉된 타사 고지를 `vendor/pulse/runtime/`에 보존한다. 앱 담당자가 배포 버전을 업데이트한다. [Microsoft 배포 문서](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)
- Python wheel 파일의 버전, PyPI 원본 주소, 대상 ABI, SHA‑256, 라이선스는 잠금 목록에 있다. 배포 ZIP은 wheel 원본과 각 라이선스·NOTICE·저자 고지 사본을 보존한다. pip에 포함된 전이 라이브러리 고지도 함께 보존한다.
